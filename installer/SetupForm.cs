// Custom frameless UI for the Archbeam installer. Dark theme matching
// the app: #0a0d10 background, amber accent, green live dot, arch logo.
// Screens: Welcome -> Installing -> Done, plus Error and the
// uninstall confirm/progress/done flow. C# 5 compatible.

using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace ArchbeamSetup
{
    internal sealed class ArchLogo : Control
    {
        public ArchLogo()
        {
            SetStyle(ControlStyles.SupportsTransparentBackColor
                   | ControlStyles.UserPaint
                   | ControlStyles.AllPaintingInWmPaint
                   | ControlStyles.OptimizedDoubleBuffer, true);
            BackColor = Color.Transparent;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float w = Width, h = Height;
            float stroke = Math.Max(3f, w / 16f);
            using (Pen pen = new Pen(Theme.Amber, stroke))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                float r = (w - stroke) / 2f;
                float cx = w / 2f;
                float top = stroke / 2f + 2;
                // Arch: semicircle on top of two straight legs.
                using (GraphicsPath path = new GraphicsPath())
                {
                    path.AddArc(cx - r, top, r * 2, r * 2, 180, 180);
                    path.AddLine(cx + r, top + r, cx + r, h - 2);
                    path.AddLine(cx - r, h - 2, cx - r, top + r);
                    g.DrawPath(pen, path);
                }
            }
            float dot = Math.Max(7f, w / 7f);
            using (SolidBrush brush = new SolidBrush(Theme.Green))
            {
                g.FillEllipse(brush, (w - dot) / 2f, h - dot - 3, dot, dot);
            }
            // Ground line.
            using (Pen line = new Pen(Theme.Line2, 2f))
            {
                g.DrawLine(line, -w * 0.25f, h - 2, w * 1.25f, h - 2);
            }
        }
    }

    internal sealed class FlatButton : Button
    {
        public bool Primary;
        public bool Danger;

        public FlatButton()
        {
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 1;
            Font = new Font("Segoe UI", 10.5f, FontStyle.Bold);
            Cursor = Cursors.Hand;
            UseVisualStyleBackColor = false;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Color bg = Primary ? Theme.Amber : Theme.Panel;
            Color border = Primary ? Theme.Amber : (Danger ? Color.FromArgb(0x4A, 0x2A, 0x2A) : Theme.Line2);
            Color fg = Primary ? Theme.AmberText : (Danger ? Theme.Red : Theme.Text);
            if (!Enabled) { bg = Theme.Panel2; fg = Theme.Dim; border = Theme.Line; }
            using (GraphicsPath path = RoundedRect(ClientRectangle, 8))
            {
                using (SolidBrush brush = new SolidBrush(bg)) g.FillPath(brush, path);
                using (Pen pen = new Pen(border)) g.DrawPath(pen, path);
            }
            TextRenderer.DrawText(g, Text, Font, ClientRectangle, fg,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }

        internal static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int d = radius * 2;
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d - 1, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d - 1, r.Bottom - d - 1, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d - 1, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal sealed class ProgressBarControl : Control
    {
        private int _percent;
        public int Percent
        {
            get { return _percent; }
            set { _percent = Math.Max(0, Math.Min(100, value)); Invalidate(); }
        }

        public ProgressBarControl()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                   | ControlStyles.OptimizedDoubleBuffer, true);
            BackColor = Theme.Bg;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle track = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath path = FlatButton.RoundedRect(track, Height / 2))
            {
                using (SolidBrush brush = new SolidBrush(Theme.Panel2)) g.FillPath(brush, path);
                using (Pen pen = new Pen(Theme.Line)) g.DrawPath(pen, path);
            }
            int fillW = (int)((Width - 2) * (_percent / 100.0));
            if (fillW > Height)
            {
                Rectangle fill = new Rectangle(1, 1, fillW, Height - 3);
                using (GraphicsPath path = FlatButton.RoundedRect(fill, (Height - 3) / 2))
                using (SolidBrush brush = new SolidBrush(Theme.Amber))
                {
                    g.FillPath(brush, path);
                }
            }
        }
    }

    internal sealed class SetupForm : Form
    {
        private readonly Options _opt;
        public int ExitCode;

        private Panel _welcome, _progress, _done, _error;
        private TextBox _dirBox;
        private CheckBox _desktopCheck, _startMenuCheck, _launchCheck, _removeDataCheck;
        private Label _progressTitle, _progressStatus, _doneTitle, _doneText, _errorText;
        private ProgressBarControl _bar;
        private FlatButton _cancelButton, _launchButton;
        private BackgroundWorker _worker;
        private CancellationTokenSource _cts;
        private bool _working;

        public SetupForm(Options opt)
        {
            _opt = opt;
            Text = opt.Uninstall ? "Uninstall Archbeam" : "Install Archbeam";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(560, 640);
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            Font = new Font("Segoe UI", 10f);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            BuildChrome();
            _welcome = BuildWelcome();
            _progress = BuildProgress();
            _done = BuildDone();
            _error = BuildError();
            ShowScreen(_welcome);
        }

        // ---------- chrome (title bar) ----------

        private void BuildChrome()
        {
            Panel bar = new Panel { Dock = DockStyle.Top, Height = 46, BackColor = Theme.Bg };
            ArchLogo logo = new ArchLogo { Size = new Size(22, 22), Location = new Point(18, 12) };
            Label name = new Label
            {
                Text = "Archbeam",
                Font = new Font("Segoe UI", 11f, FontStyle.Bold),
                ForeColor = Theme.Text,
                AutoSize = true,
                Location = new Point(48, 13)
            };
            Label version = new Label
            {
                Text = "v" + BuildInfo.Version,
                Font = new Font("Segoe UI", 9f),
                ForeColor = Theme.Dim,
                AutoSize = true,
                Location = new Point(112, 15)
            };
            Label close = new Label
            {
                Text = "✕",
                Font = new Font("Segoe UI", 12f),
                ForeColor = Theme.Muted,
                Size = new Size(40, 46),
                Location = new Point(ClientSize.Width - 40, 0),
                TextAlign = ContentAlignment.MiddleCenter,
                Cursor = Cursors.Hand
            };
            close.Click += delegate { RequestClose(); };
            close.MouseEnter += delegate { close.ForeColor = Theme.Red; };
            close.MouseLeave += delegate { close.ForeColor = Theme.Muted; };
            Panel rule = new Panel
            {
                Dock = DockStyle.Bottom, Height = 1, BackColor = Theme.Line
            };
            bar.Controls.Add(logo);
            bar.Controls.Add(name);
            bar.Controls.Add(version);
            bar.Controls.Add(close);
            bar.Controls.Add(rule);
            Controls.Add(bar);

            // Drag the frameless window by the title bar.
            MouseEventHandler drag = delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left)
                {
                    ReleaseCapture();
                    SendMessage(Handle, 0xA1, 0x2, 0);
                }
            };
            bar.MouseDown += drag;
            name.MouseDown += drag;
            logo.MouseDown += drag;
        }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (Pen pen = new Pen(Theme.Line2))
                e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_working && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                RequestClose();
                return;
            }
            base.OnFormClosing(e);
        }

        private void RequestClose()
        {
            if (!_working) { Close(); return; }
            DialogResult r = MessageBox.Show(this,
                _opt.Uninstall
                    ? "Uninstall is still running. Cancel it?"
                    : "Install is still running. Cancel and roll back?",
                "Archbeam", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (r == DialogResult.Yes && _cts != null) _cts.Cancel();
        }

        // ---------- screens ----------

        private Panel NewScreen()
        {
            Panel p = new Panel
            {
                Location = new Point(0, 46),
                Size = new Size(ClientSize.Width, ClientSize.Height - 46),
                BackColor = Theme.Bg,
                Visible = false
            };
            Controls.Add(p);
            return p;
        }

        private void ShowScreen(Panel screen)
        {
            foreach (Panel p in new[] { _welcome, _progress, _done, _error })
                if (p != null) p.Visible = (p == screen);
            if (screen != null) screen.BringToFront();
        }

        private static Label MakeLabel(string text, float size, FontStyle style, Color color,
            int x, int y, int width)
        {
            return new Label
            {
                Text = text,
                Font = new Font("Segoe UI", size, style),
                ForeColor = color,
                Location = new Point(x, y),
                Size = new Size(width, 0),
                AutoSize = false,
                Height = (int)(size * 2.1f)
            };
        }

        private CheckBox MakeCheck(string text, bool isChecked, int x, int y)
        {
            return new CheckBox
            {
                Text = text,
                Checked = isChecked,
                Font = new Font("Segoe UI", 10f),
                ForeColor = Theme.Text,
                BackColor = Theme.Bg,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(x, y),
                Size = new Size(440, 26),
                Cursor = Cursors.Hand
            };
        }

        private Panel BuildWelcome()
        {
            Panel p = NewScreen();
            ArchLogo logo = new ArchLogo { Size = new Size(72, 72), Location = new Point(244, 34) };
            p.Controls.Add(logo);

            Label title = MakeLabel(_opt.Uninstall ? "Uninstall Archbeam" : "Install Archbeam",
                24f, FontStyle.Bold, Theme.Text, 40, 126, 480);
            title.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(title);

            Label sub = MakeLabel(_opt.Uninstall
                    ? "Archbeam will be removed from this PC.\nYour projects and settings are kept unless you say otherwise."
                    : "Run local projects. Share them instantly.\nVersion " + BuildInfo.Version + " · installs for your user only, no admin needed.",
                10.5f, FontStyle.Regular, Theme.Muted, 40, 172, 480);
            sub.Height = 48;
            sub.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(sub);

            int y = 248;
            if (!_opt.Uninstall)
            {
                p.Controls.Add(MakeLabel("INSTALL LOCATION", 8f, FontStyle.Bold, Theme.Dim, 60, y, 440));
                y += 24;
                Panel dirPanel = new Panel
                {
                    Location = new Point(60, y),
                    Size = new Size(440, 42),
                    BackColor = Theme.Panel
                };
                dirPanel.Paint += delegate(object s, PaintEventArgs e)
                {
                    using (Pen pen = new Pen(Theme.Line2))
                        e.Graphics.DrawRectangle(pen, 0, 0, dirPanel.Width - 1, dirPanel.Height - 1);
                };
                _dirBox = new TextBox
                {
                    Text = _opt.InstallDir,
                    Font = new Font("Consolas", 9.5f),
                    ForeColor = Theme.Text,
                    BackColor = Theme.Panel,
                    BorderStyle = BorderStyle.None,
                    Location = new Point(12, 12),
                    Size = new Size(336, 22)
                };
                Label browse = new Label
                {
                    Text = "Browse…",
                    Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                    ForeColor = Theme.Amber,
                    Location = new Point(356, 11),
                    Size = new Size(76, 22),
                    TextAlign = ContentAlignment.MiddleRight,
                    Cursor = Cursors.Hand
                };
                browse.Click += delegate
                {
                    using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                    {
                        dlg.Description = "Choose where Archbeam will be installed";
                        dlg.SelectedPath = _dirBox.Text;
                        if (dlg.ShowDialog(this) == DialogResult.OK)
                        {
                            string chosen = dlg.SelectedPath;
                            if (!chosen.EndsWith("Archbeam", StringComparison.OrdinalIgnoreCase))
                                chosen = Path.Combine(chosen, "Archbeam");
                            _dirBox.Text = chosen;
                        }
                    }
                };
                dirPanel.Controls.Add(_dirBox);
                dirPanel.Controls.Add(browse);
                p.Controls.Add(dirPanel);
                y += 62;

                _desktopCheck = MakeCheck("Create a desktop shortcut", true, 60, y); y += 32;
                _startMenuCheck = MakeCheck("Create a Start Menu shortcut", true, 60, y); y += 32;
                _launchCheck = MakeCheck("Launch Archbeam when setup finishes", true, 60, y); y += 32;
                p.Controls.Add(_desktopCheck);
                p.Controls.Add(_startMenuCheck);
                p.Controls.Add(_launchCheck);
            }
            else
            {
                Label where = MakeLabel("Installed at\n" + _opt.InstallDir,
                    10f, FontStyle.Regular, Theme.Muted, 60, y, 440);
                where.Height = 52;
                p.Controls.Add(where);
                y += 70;
                _removeDataCheck = MakeCheck(
                    "Also remove my Archbeam data (projects, settings, cloudflared)",
                    false, 60, y);
                _removeDataCheck.Size = new Size(460, 26);
                p.Controls.Add(_removeDataCheck);
                y += 32;
            }

            FlatButton action = new FlatButton
            {
                Text = _opt.Uninstall ? "Uninstall" : "Install",
                Primary = !_opt.Uninstall,
                Danger = _opt.Uninstall,
                Size = new Size(440, 50),
                Location = new Point(60, 492)
            };
            action.Click += delegate { StartWork(); };
            p.Controls.Add(action);

            Label foot = MakeLabel(_opt.Uninstall
                    ? "You can reinstall any time from the Archbeam website."
                    : "Free and open source (MIT). Not affiliated with Cloudflare.",
                8.5f, FontStyle.Regular, Theme.Dim, 40, 552, 480);
            foot.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(foot);
            return p;
        }

        private Panel BuildProgress()
        {
            Panel p = NewScreen();
            ArchLogo logo = new ArchLogo { Size = new Size(56, 56), Location = new Point(252, 90) };
            p.Controls.Add(logo);
            _progressTitle = MakeLabel("Installing Archbeam…", 18f, FontStyle.Bold, Theme.Text, 40, 172, 480);
            _progressTitle.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(_progressTitle);
            _bar = new ProgressBarControl { Location = new Point(60, 250), Size = new Size(440, 12) };
            p.Controls.Add(_bar);
            _progressStatus = MakeLabel("", 9.5f, FontStyle.Regular, Theme.Muted, 60, 278, 440);
            _progressStatus.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(_progressStatus);
            _cancelButton = new FlatButton
            {
                Text = "Cancel",
                Size = new Size(160, 42),
                Location = new Point(200, 492)
            };
            _cancelButton.Click += delegate { RequestClose(); };
            p.Controls.Add(_cancelButton);
            return p;
        }

        private Panel BuildDone()
        {
            Panel p = NewScreen();
            ArchLogo logo = new ArchLogo { Size = new Size(72, 72), Location = new Point(244, 80) };
            p.Controls.Add(logo);
            _doneTitle = MakeLabel("Archbeam is installed", 22f, FontStyle.Bold, Theme.Text, 40, 180, 480);
            _doneTitle.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(_doneTitle);
            _doneText = MakeLabel("", 10.5f, FontStyle.Regular, Theme.Muted, 40, 228, 480);
            _doneText.Height = 60;
            _doneText.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(_doneText);
            _launchButton = new FlatButton
            {
                Text = "Launch Archbeam",
                Primary = true,
                Size = new Size(440, 50),
                Location = new Point(60, 420)
            };
            _launchButton.Click += delegate
            {
                LaunchArchbeam();
                Close();
            };
            p.Controls.Add(_launchButton);
            FlatButton close = new FlatButton
            {
                Text = "Close",
                Size = new Size(440, 46),
                Location = new Point(60, 484)
            };
            close.Click += delegate { Close(); };
            p.Controls.Add(close);
            return p;
        }

        private Panel BuildError()
        {
            Panel p = NewScreen();
            Label bang = MakeLabel("!", 40f, FontStyle.Bold, Theme.Red, 230, 70, 100);
            bang.Height = 70;
            bang.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(bang);
            Label title = MakeLabel("Something went wrong", 20f, FontStyle.Bold, Theme.Text, 40, 160, 480);
            title.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(title);
            _errorText = MakeLabel("", 10.5f, FontStyle.Regular, Theme.Muted, 70, 215, 420);
            _errorText.Height = 150;
            _errorText.TextAlign = ContentAlignment.MiddleCenter;
            p.Controls.Add(_errorText);
            FlatButton retry = new FlatButton
            {
                Text = "Try again",
                Primary = true,
                Size = new Size(440, 50),
                Location = new Point(60, 420)
            };
            retry.Click += delegate { ShowScreen(_welcome); };
            p.Controls.Add(retry);
            FlatButton close = new FlatButton
            {
                Text = "Close",
                Size = new Size(440, 46),
                Location = new Point(60, 484)
            };
            close.Click += delegate { Close(); };
            p.Controls.Add(close);
            return p;
        }

        // ---------- work ----------

        private void StartWork()
        {
            if (!_opt.Uninstall)
            {
                string problem = Installer.ValidateInstallDir(_dirBox.Text);
                if (problem != null)
                {
                    MessageBox.Show(this, problem, "Archbeam",
                        MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                _opt.InstallDir = _dirBox.Text.Trim();

                if (Installer.RunningArchbeamProcesses().Count > 0)
                {
                    DialogResult r = MessageBox.Show(this,
                        "Archbeam is currently running. Setup needs to close it to continue.\n\nClose Archbeam and install?",
                        "Archbeam", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                    if (r != DialogResult.Yes) return;
                    Installer.CloseRunningArchbeam();
                }
            }

            _progressTitle.Text = _opt.Uninstall ? "Uninstalling Archbeam…" : "Installing Archbeam…";
            _bar.Percent = 0;
            _progressStatus.Text = "Starting…";
            ShowScreen(_progress);

            bool desktop = _desktopCheck != null && _desktopCheck.Checked;
            bool startMenu = _startMenuCheck != null && _startMenuCheck.Checked;
            bool removeData = _removeDataCheck != null && _removeDataCheck.Checked;
            string dir = _opt.InstallDir;
            bool uninstall = _opt.Uninstall;

            _cts = new CancellationTokenSource();
            CancellationToken token = _cts.Token;
            _worker = new BackgroundWorker { WorkerSupportsCancellation = true };
            _worker.DoWork += delegate
            {
                Action<ProgressInfo> report = delegate(ProgressInfo info)
                {
                    if (IsDisposed) return;
                    BeginInvoke((MethodInvoker)delegate
                    {
                        _bar.Percent = info.Percent;
                        _progressStatus.Text = info.Status;
                    });
                };
                if (uninstall)
                    Installer.Uninstall(dir, removeData, report, token);
                else
                    Installer.Install(dir, desktop, startMenu, report, token);
            };
            _worker.RunWorkerCompleted += delegate(object s, RunWorkerCompletedEventArgs e)
            {
                _working = false;
                if (e.Error != null)
                {
                    ExitCode = 1;
                    if (e.Error is OperationCanceledException)
                    {
                        _errorText.Text = (_opt.Uninstall ? "Uninstall" : "Install")
                            + " cancelled. Nothing was changed.";
                    }
                    else
                    {
                        _errorText.Text = e.Error.Message;
                    }
                    ShowScreen(_error);
                    return;
                }
                ExitCode = 0;
                if (_opt.Uninstall)
                {
                    _doneTitle.Text = "Archbeam is uninstalled";
                    _doneText.Text = removeData
                        ? "Archbeam and its data have been removed from this PC."
                        : "Archbeam has been removed. Your projects and settings\nwere kept, in case you reinstall later.";
                    _launchButton.Visible = false;
                }
                else
                {
                    _doneTitle.Text = "Archbeam is installed";
                    _doneText.Text = "Installed at\n" + _opt.InstallDir;
                    _launchButton.Visible = true;
                    if (_launchCheck != null && _launchCheck.Checked)
                    {
                        LaunchArchbeam();
                        Close();
                        return;
                    }
                }
                ShowScreen(_done);
            };
            _working = true;
            _worker.RunWorkerAsync();
        }

        private void LaunchArchbeam()
        {
            try
            {
                Process.Start(new ProcessStartInfo(
                    Path.Combine(_opt.InstallDir, "Archbeam.exe"))
                {
                    WorkingDirectory = _opt.InstallDir,
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Could not launch Archbeam:\n" + ex.Message,
                    "Archbeam", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }
}
