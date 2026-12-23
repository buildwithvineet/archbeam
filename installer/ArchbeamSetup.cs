// Archbeam custom installer / uninstaller.
//
// A single-file, per-user installer with a fully custom dark UI that
// matches the Archbeam app (no Windows wizard chrome). Built with the
// inbox .NET Framework C# compiler on the release runner; runs on any
// Windows 10/11 machine (.NET Framework 4.8 ships with Windows).
//
// The app payload (a zip of the Electron win-unpacked folder) is
// embedded as the manifest resource "ArchbeamPayload.zip" at build time
// by installer/build.ps1. Version comes from the generated BuildInfo
// class (also written by build.ps1 from package.json).
//
// Usage:
//   Archbeam-Setup-<version>.exe              interactive install
//   Archbeam-Setup-<version>.exe /S           silent install (defaults)
//   Archbeam-Setup-<version>.exe /S --launch  silent install, then start
//                                            Archbeam (in-app update flow)
//   Uninstall.exe --uninstall                interactive uninstall
//   Uninstall.exe --uninstall /S             silent uninstall
//   --dir=<path>                             install location override
//
// C# 5 compatible (the .NET Framework csc.exe is old): no string
// interpolation, no null-conditional operators, no out-var.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace ArchbeamSetup
{
    internal static class Theme
    {
        public static readonly Color Bg = Color.FromArgb(0x0A, 0x0D, 0x10);
        public static readonly Color Panel = Color.FromArgb(0x11, 0x16, 0x1C);
        public static readonly Color Panel2 = Color.FromArgb(0x15, 0x1C, 0x23);
        public static readonly Color Line = Color.FromArgb(0x1F, 0x28, 0x31);
        public static readonly Color Line2 = Color.FromArgb(0x2A, 0x35, 0x40);
        public static readonly Color Text = Color.FromArgb(0xE8, 0xEE, 0xF4);
        public static readonly Color Muted = Color.FromArgb(0x8D, 0x9A, 0xA8);
        public static readonly Color Dim = Color.FromArgb(0x5D, 0x6B, 0x78);
        public static readonly Color Amber = Color.FromArgb(0xF2, 0xA3, 0x3C);
        public static readonly Color AmberText = Color.FromArgb(0x1A, 0x12, 0x06);
        public static readonly Color Green = Color.FromArgb(0x41, 0xD9, 0x8D);
        public static readonly Color Red = Color.FromArgb(0xF2, 0x6D, 0x6D);
    }

    internal sealed class Options
    {
        public bool Uninstall;
        public bool Silent;
        public bool CleanupSelf;
        public bool LaunchAfterInstall;
        public string InstallDir;
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            Options opt = ParseArgs(args);

            // Uninstalling from inside the install folder: copy ourselves
            // to temp and relaunch, so the folder can be deleted fully.
            if (opt.Uninstall && !opt.CleanupSelf && IsInsideInstallDir(opt.InstallDir))
            {
                try
                {
                    string tempCopy = Path.Combine(Path.GetTempPath(),
                        "ArchbeamUninstall-" + Guid.NewGuid().ToString("N") + ".exe");
                    File.Copy(Application.ExecutablePath, tempCopy, true);
                    string relaunch = "--uninstall --cleanup-self --dir=\"" + opt.InstallDir + "\""
                        + (opt.Silent ? " /S" : "");
                    Process.Start(new ProcessStartInfo(tempCopy, relaunch) { UseShellExecute = true });
                    return 0;
                }
                catch (Exception ex)
                {
                    if (opt.Silent) return 1;
                    MessageBox.Show("Could not start the uninstaller:\n" + ex.Message,
                        "Archbeam", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }

            if (opt.Silent)
            {
                try
                {
                    if (opt.Uninstall)
                    {
                        Installer.Uninstall(opt.InstallDir, false, null, CancellationToken.None);
                    }
                    else
                    {
                        // Silent update: make sure the old app has exited
                        // (it quits itself first; this is the safety net)
                        // so payload files are not locked during the swap.
                        Installer.CloseRunningArchbeam();
                        Installer.Install(opt.InstallDir, true, true, null, CancellationToken.None);
                        if (opt.LaunchAfterInstall)
                            Installer.LaunchArchbeam(opt.InstallDir);
                    }
                    return 0;
                }
                catch (Exception ex)
                {
                    // Never fail silently: log it, and if this was a
                    // silent update, relaunch the previous version so
                    // the user is not left with a closed app.
                    try
                    {
                        string logDir = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                            "Archbeam");
                        Directory.CreateDirectory(logDir);
                        File.AppendAllText(Path.Combine(logDir, "update.log"),
                            DateTime.Now.ToString("o") + " [installer] silent install failed: "
                            + ex.Message + Environment.NewLine);
                    }
                    catch { /* logging must not mask the failure */ }
                    if (!opt.Uninstall && opt.LaunchAfterInstall)
                    {
                        try { Installer.LaunchArchbeam(opt.InstallDir); }
                        catch { /* old exe may be mid-swap; user can start manually */ }
                    }
                    return 1;
                }
                finally
                {
                    ScheduleSelfDelete(opt);
                }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (SetupForm form = new SetupForm(opt))
            {
                Application.Run(form);
                ScheduleSelfDelete(opt);
                return form.ExitCode;
            }
        }

        private static void ScheduleSelfDelete(Options opt)
        {
            if (!opt.CleanupSelf) return;
            try
            {
                string self = Application.ExecutablePath;
                Process.Start(new ProcessStartInfo("cmd.exe",
                    "/c ping 127.0.0.1 -n 3 > nul & del /f /q \"" + self + "\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
            }
            catch { /* temp file; harmless if it lingers */ }
        }

        private static bool IsInsideInstallDir(string installDir)
        {
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
                return string.Equals(
                    Path.GetFullPath(exeDir).TrimEnd('\\'),
                    Path.GetFullPath(installDir).TrimEnd('\\'),
                    StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        private static Options ParseArgs(string[] args)
        {
            Options opt = new Options();
            opt.InstallDir = Installer.DefaultInstallDir();
            foreach (string a in args)
            {
                string s = a.Trim();
                if (s.Equals("--uninstall", StringComparison.OrdinalIgnoreCase)) opt.Uninstall = true;
                else if (s.Equals("/S", StringComparison.OrdinalIgnoreCase)
                      || s.Equals("--silent", StringComparison.OrdinalIgnoreCase)
                      || s.Equals("/silent", StringComparison.OrdinalIgnoreCase)) opt.Silent = true;
                else if (s.Equals("--cleanup-self", StringComparison.OrdinalIgnoreCase)) opt.CleanupSelf = true;
                else if (s.Equals("--launch", StringComparison.OrdinalIgnoreCase)
                      || s.Equals("--relaunch", StringComparison.OrdinalIgnoreCase)) opt.LaunchAfterInstall = true;
                else if (s.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase))
                    opt.InstallDir = s.Substring(6).Trim('"');
            }
            // A silent update launched by the pre-rebrand app passes its
            // old install folder; land in the Archbeam folder instead.
            if (!opt.Uninstall)
                opt.InstallDir = Installer.NormalizeInstallDir(opt.InstallDir);
            // A copy named Uninstall.exe implies uninstall mode.
            string exeName = Path.GetFileNameWithoutExtension(Application.ExecutablePath);
            if (exeName.Equals("Uninstall", StringComparison.OrdinalIgnoreCase)) opt.Uninstall = true;
            if (opt.Uninstall && !HasDirArg(args))
            {
                string registered = Installer.RegisteredInstallDir();
                if (!string.IsNullOrEmpty(registered)) opt.InstallDir = registered;
            }
            return opt;
        }

        private static bool HasDirArg(string[] args)
        {
            foreach (string a in args)
                if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }
    }

    internal sealed class ProgressInfo
    {
        public int Percent;
        public string Status;
        public ProgressInfo(int percent, string status) { Percent = percent; Status = status; }
    }

    internal static class Installer
    {
        private const string UninstallKey =
            @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Archbeam";

        // Previous app name (pre-rebrand). Used only to migrate an old
        // install: carry its data over, then remove its shortcuts,
        // registry entry and install folder.
        private const string LegacyName = "Portway";
        private const string LegacyUninstallKey =
            @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Portway";

        public static string DefaultInstallDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "Archbeam");
        }

        public static string RegisteredInstallDir()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallKey))
                {
                    if (key == null) return null;
                    object v = key.GetValue("InstallLocation");
                    return v == null ? null : v.ToString();
                }
            }
            catch { return null; }
        }

        // If the target folder is the old app's folder (…\Programs\Portway),
        // retarget to the sibling Archbeam folder.
        public static string NormalizeInstallDir(string dir)
        {
            try
            {
                string full = Path.GetFullPath(dir.Trim()).TrimEnd('\\');
                if (string.Equals(Path.GetFileName(full), LegacyName,
                        StringComparison.OrdinalIgnoreCase))
                    return Path.Combine(Path.GetDirectoryName(full), "Archbeam");
                return full;
            }
            catch { return dir; }
        }

        public static string ValidateInstallDir(string dir)
        {
            if (string.IsNullOrWhiteSpace(dir)) return "Choose an install location.";
            string full;
            try { full = Path.GetFullPath(dir.Trim()); }
            catch { return "That install location is not a valid path."; }
            string root = Path.GetPathRoot(full);
            if (string.Equals(full.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                return "Archbeam cannot be installed to the root of a drive.";
            string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            if (full.StartsWith(windows, StringComparison.OrdinalIgnoreCase))
                return "Archbeam cannot be installed inside the Windows folder.";
            return null;
        }

        public static List<Process> RunningArchbeamProcesses()
        {
            List<Process> found = new List<Process>();
            int self = Process.GetCurrentProcess().Id;
            // Include the pre-rebrand exe name so a silent update from
            // the old app closes it before files are swapped/removed.
            foreach (string name in new string[] { "Archbeam", LegacyName })
            {
                foreach (Process p in Process.GetProcessesByName(name))
                {
                    if (p.Id != self) found.Add(p);
                }
            }
            return found;
        }

        public static void LaunchArchbeam(string installDir)
        {
            string exePath = Path.Combine(installDir, "Archbeam.exe");
            Process.Start(new ProcessStartInfo(exePath)
            {
                WorkingDirectory = installDir,
                UseShellExecute = true
            });
        }

        public static void CloseRunningArchbeam()
        {
            foreach (Process p in RunningArchbeamProcesses())
            {
                try
                {
                    if (!p.CloseMainWindow() || !p.WaitForExit(3000))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { /* already gone */ }
                finally { p.Dispose(); }
            }
        }

        private static Stream OpenPayload()
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            Stream s = asm.GetManifestResourceStream("ArchbeamPayload.zip");
            if (s == null)
                throw new InvalidOperationException(
                    "This setup file is incomplete (payload missing). Please download it again.");
            return s;
        }

        public static void Install(string installDir, bool desktopShortcut, bool startMenuShortcut,
            Action<ProgressInfo> report, CancellationToken cancel)
        {
            installDir = NormalizeInstallDir(installDir);
            string problem = ValidateInstallDir(installDir);
            if (problem != null) throw new InvalidOperationException(problem);
            installDir = Path.GetFullPath(installDir.Trim());

            using (Stream payload = OpenPayload())
            using (ZipArchive zip = new ZipArchive(payload, ZipArchiveMode.Read))
            {
                long totalBytes = 0;
                foreach (ZipArchiveEntry e in zip.Entries) totalBytes += e.Length;

                // Disk-space sanity: payload + headroom.
                string driveRoot = Path.GetPathRoot(installDir);
                DriveInfo drive = new DriveInfo(driveRoot);
                if (drive.AvailableFreeSpace < totalBytes + 64L * 1024 * 1024)
                    throw new InvalidOperationException(
                        "Not enough free space on " + driveRoot + " to install Archbeam.");

                string parent = Path.GetDirectoryName(installDir);
                Directory.CreateDirectory(parent);
                string staging = installDir + ".installing-" + Guid.NewGuid().ToString("N");
                string backup = installDir + ".old-" + Guid.NewGuid().ToString("N");
                bool swapped = false;
                try
                {
                    Directory.CreateDirectory(staging);
                    Extract(zip, staging, totalBytes, report, cancel);

                    // Put a copy of this installer in the install folder as
                    // the uninstaller.
                    File.Copy(Application.ExecutablePath,
                        Path.Combine(staging, "Uninstall.exe"), true);

                    Report(report, 96, "Finishing up…");
                    if (Directory.Exists(installDir))
                        Directory.Move(installDir, backup);
                    try
                    {
                        Directory.Move(staging, installDir);
                        swapped = true;
                    }
                    catch
                    {
                        if (Directory.Exists(backup) && !Directory.Exists(installDir))
                            Directory.Move(backup, installDir);
                        throw;
                    }
                    if (Directory.Exists(backup))
                        TryDeleteDirectory(backup);

                    string exePath = Path.Combine(installDir, "Archbeam.exe");
                    if (desktopShortcut)
                        CreateShortcut(Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                            "Archbeam.lnk"), exePath, installDir);
                    if (startMenuShortcut)
                        CreateShortcut(Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.StartMenu),
                            "Programs", "Archbeam.lnk"), exePath, installDir);

                    WriteRegistry(installDir, totalBytes);
                    // Rebrand migration: carry old data over, then remove
                    // the old install (best-effort; never fails the install).
                    CleanupLegacyInstall(installDir);
                    Report(report, 100, "Done");
                }
                catch
                {
                    // Roll back: remove staging; if the swap already happened
                    // the new install is complete, so leave it.
                    TryDeleteDirectory(staging);
                    if (!swapped && Directory.Exists(backup) && !Directory.Exists(installDir))
                    {
                        try { Directory.Move(backup, installDir); } catch { }
                    }
                    throw;
                }
            }
        }

        private static void Extract(ZipArchive zip, string destDir, long totalBytes,
            Action<ProgressInfo> report, CancellationToken cancel)
        {
            long doneBytes = 0;
            byte[] buffer = new byte[1024 * 256];
            string destFull = Path.GetFullPath(destDir);
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                cancel.ThrowIfCancellationRequested();
                if (string.IsNullOrEmpty(entry.Name)) continue; // directory entry
                string target = Path.GetFullPath(Path.Combine(destDir,
                    entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                // Zip-slip guard.
                if (!target.StartsWith(destFull, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Corrupt payload entry: " + entry.FullName);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                using (Stream src = entry.Open())
                using (FileStream dst = new FileStream(target, FileMode.Create, FileAccess.Write))
                {
                    int read;
                    while ((read = src.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        cancel.ThrowIfCancellationRequested();
                        dst.Write(buffer, 0, read);
                        doneBytes += read;
                        int pct = totalBytes > 0
                            ? (int)Math.Min(95, doneBytes * 95 / totalBytes) : 95;
                        Report(report, pct, "Installing " + entry.Name);
                    }
                }
            }
        }

        // After a successful install, migrate a pre-rebrand install:
        // copy its settings/projects (and managed cloudflared) into the
        // new userData folder if not already there, then remove its
        // shortcuts, uninstall registry entry and install folder.
        // User data itself is never deleted here. Best-effort throughout.
        private static void CleanupLegacyInstall(string installDir)
        {
            try { MigrateLegacyUserData(); } catch { }

            string legacyDir = null;
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(LegacyUninstallKey))
                {
                    if (key != null)
                    {
                        object v = key.GetValue("InstallLocation");
                        if (v != null) legacyDir = v.ToString();
                    }
                }
            }
            catch { }
            if (string.IsNullOrEmpty(legacyDir))
            {
                legacyDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Programs", LegacyName);
            }
            try
            {
                string legacyFull = Path.GetFullPath(legacyDir).TrimEnd('\\');
                string installFull = Path.GetFullPath(installDir).TrimEnd('\\');
                bool sameDir = string.Equals(legacyFull, installFull,
                    StringComparison.OrdinalIgnoreCase);
                // Only delete a folder that really is the old install.
                bool looksLikeLegacy = Directory.Exists(legacyFull) &&
                    (File.Exists(Path.Combine(legacyFull, LegacyName + ".exe")) ||
                     File.Exists(Path.Combine(legacyFull, "Uninstall.exe")));
                if (!sameDir && looksLikeLegacy)
                {
                    CloseRunningArchbeam();
                    TryDeleteDirectory(legacyFull);
                }
            }
            catch { }
            TryDeleteFile(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                LegacyName + ".lnk"));
            TryDeleteFile(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.StartMenu),
                "Programs", LegacyName + ".lnk"));
            try { Registry.CurrentUser.DeleteSubKeyTree(LegacyUninstallKey, false); } catch { }
        }

        private static void MigrateLegacyUserData()
        {
            string roaming = Environment.GetFolderPath(
                Environment.SpecialFolder.ApplicationData);
            string legacyDir = Path.Combine(roaming, LegacyName);
            string newDir = Path.Combine(roaming, "Archbeam");
            if (!Directory.Exists(legacyDir)) return;
            Directory.CreateDirectory(newDir);
            foreach (string name in new string[] { "settings.json", "projects.json" })
            {
                string from = Path.Combine(legacyDir, name);
                string to = Path.Combine(newDir, name);
                if (!File.Exists(to) && File.Exists(from)) File.Copy(from, to);
            }
            string legacyBin = Path.Combine(legacyDir, "bin");
            if (Directory.Exists(legacyBin))
            {
                string bin = Path.Combine(newDir, "bin");
                Directory.CreateDirectory(bin);
                foreach (string from in Directory.GetFiles(legacyBin))
                {
                    string to = Path.Combine(bin, Path.GetFileName(from));
                    if (!File.Exists(to)) File.Copy(from, to);
                }
            }
        }

        public static void Uninstall(string installDir, bool removeData,
            Action<ProgressInfo> report, CancellationToken cancel)
        {
            installDir = Path.GetFullPath(installDir.Trim());
            Report(report, 10, "Closing Archbeam…");
            CloseRunningArchbeam();
            cancel.ThrowIfCancellationRequested();

            Report(report, 30, "Removing shortcuts…");
            TryDeleteFile(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Archbeam.lnk"));
            TryDeleteFile(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.StartMenu),
                "Programs", "Archbeam.lnk"));

            Report(report, 55, "Removing Archbeam…");
            if (Directory.Exists(installDir))
            {
                // The running uninstaller is a temp copy, so this can go.
                DeleteDirectoryWithRetry(installDir);
            }

            Report(report, 80, "Cleaning up…");
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }

            if (removeData)
            {
                TryDeleteDirectory(Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Archbeam"));
                TryDeleteDirectory(Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Archbeam"));
                // Pre-rebrand data folders go too when the user asks for
                // a full data removal.
                TryDeleteDirectory(Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), LegacyName));
                TryDeleteDirectory(Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), LegacyName));
            }
            Report(report, 100, "Done");
        }

        private static void WriteRegistry(string installDir, long payloadBytes)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                key.SetValue("DisplayName", "Archbeam");
                key.SetValue("DisplayVersion", BuildInfo.Version);
                key.SetValue("Publisher", "Vineet Singh");
                key.SetValue("InstallLocation", installDir);
                key.SetValue("UninstallString",
                    "\"" + Path.Combine(installDir, "Uninstall.exe") + "\" --uninstall");
                key.SetValue("QuietUninstallString",
                    "\"" + Path.Combine(installDir, "Uninstall.exe") + "\" --uninstall /S");
                key.SetValue("DisplayIcon", Path.Combine(installDir, "Archbeam.exe") + ",0");
                key.SetValue("EstimatedSize", (int)(payloadBytes / 1024), RegistryValueKind.DWord);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        private static void CreateShortcut(string linkPath, string target, string workDir)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(linkPath));
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object shortcut = shellType.InvokeMember("CreateShortcut",
                    BindingFlags.InvokeMethod, null, shell, new object[] { linkPath });
                Type st = shortcut.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut,
                    new object[] { target });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut,
                    new object[] { workDir });
                st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut,
                    new object[] { target + ",0" });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut,
                    new object[] { "Run local projects. Share them instantly." });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
            finally
            {
                Marshal.ReleaseComObject(shell);
            }
            // Stamp the shortcut with Archbeam's AppUserModelID (matching
            // build.appId / app.setAppUserModelId in the app) so the
            // taskbar, jump list and Start search group it as "Archbeam"
            // with the Archbeam icon — never "Electron". Best-effort: a
            // failure here must not fail the install.
            TrySetShortcutAppUserModelId(linkPath, "com.archbeam.app");
        }

        // ---- AppUserModelID on .lnk via IPropertyStore (best-effort) ----

        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        private struct PropertyKey
        {
            public Guid FmtId;
            public uint Pid;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PropVariant
        {
            public ushort Vt;
            public ushort Reserved1;
            public ushort Reserved2;
            public ushort Reserved3;
            public IntPtr PointerValue;
            public IntPtr PointerValue2;
        }

        [ComImport]
        [Guid("0000010b-0000-0000-c000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPersistFile
        {
            void GetClassID(out Guid classId);
            [PreserveSig] int IsDirty();
            void Load([MarshalAs(UnmanagedType.LPWStr)] string fileName, uint mode);
            void Save([MarshalAs(UnmanagedType.LPWStr)] string fileName,
                [MarshalAs(UnmanagedType.Bool)] bool remember);
            void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string fileName);
            void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string fileName);
        }

        [ComImport]
        [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            void GetCount(out uint count);
            void GetAt(uint index, out PropertyKey key);
            void GetValue(ref PropertyKey key, out PropVariant value);
            void SetValue(ref PropertyKey key, ref PropVariant value);
            void Commit();
        }

        private static void TrySetShortcutAppUserModelId(string linkPath, string appId)
        {
            object link = null;
            IntPtr valuePtr = IntPtr.Zero;
            try
            {
                Type shellLinkType = Type.GetTypeFromCLSID(
                    new Guid("00021401-0000-0000-c000-000000000046"));
                link = Activator.CreateInstance(shellLinkType);
                IPersistFile persist = (IPersistFile)link;
                persist.Load(linkPath, 0);
                IPropertyStore store = (IPropertyStore)link;
                PropertyKey key = new PropertyKey
                {
                    // PKEY_AppUserModel_ID
                    FmtId = new Guid("9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3"),
                    Pid = 5
                };
                valuePtr = Marshal.StringToCoTaskMemUni(appId);
                PropVariant value = new PropVariant
                {
                    Vt = 31, // VT_LPWSTR
                    PointerValue = valuePtr
                };
                store.SetValue(ref key, ref value);
                store.Commit();
                persist.Save(linkPath, true);
            }
            catch
            {
                // Non-fatal: the shortcut still works without the stamp.
            }
            finally
            {
                if (valuePtr != IntPtr.Zero) Marshal.FreeCoTaskMem(valuePtr);
                if (link != null) Marshal.ReleaseComObject(link);
            }
        }

        private static void DeleteDirectoryWithRetry(string dir)
        {
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try { Directory.Delete(dir, true); return; }
                catch
                {
                    if (attempt == 4) throw;
                    Thread.Sleep(400);
                }
            }
        }

        private static void TryDeleteDirectory(string dir)
        {
            try { if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch { }
        }

        private static void TryDeleteFile(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        private static void Report(Action<ProgressInfo> report, int pct, string status)
        {
            if (report != null) report(new ProgressInfo(pct, status));
        }
    }
}
