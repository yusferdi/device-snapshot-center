using Microsoft.Win32;
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace DeviceSnapshotBroker
{
    internal static class Program
    {
        private static void Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--bridge")
            {
                int parsedSessionId;
                int sessionId = args.Length > 1 && int.TryParse(args[1], out parsedSessionId)
                    ? parsedSessionId
                    : NativeMethods.FindActiveSessionId();
                new SecureDesktopBridge(sessionId).Run();
                return;
            }

            if (Environment.UserInteractive && args.Length > 0 && args[0] == "--diagnose")
            {
                Console.WriteLine(BrokerService.Diagnose());
                return;
            }

            ServiceBase.Run(new BrokerService());
        }
    }

    internal sealed class BrokerService : ServiceBase
    {
        private const string RegistryPath = @"SOFTWARE\DeviceSnapshotCenter\Broker";
        private readonly object sync = new object();
        private Timer timer;
        private int workerProcessId;
        private int workerSessionId = -1;
        private int bridgeProcessId;
        private int bridgeSessionId = -1;

        public BrokerService()
        {
            ServiceName = "DeviceSnapshotBroker";
            CanStop = true;
            CanShutdown = true;
            CanHandleSessionChangeEvent = true;
            AutoLog = false;
        }

        protected override void OnStart(string[] args)
        {
            Log("broker started");
            timer = new Timer(_ => EnsureWorker(), null, 0, 5000);
        }

        protected override void OnStop()
        {
            if (timer != null) timer.Dispose();
            timer = null;
            StopWorker("service stopped");
            StopBridge("service stopped");
            Log("broker stopped");
        }

        protected override void OnShutdown()
        {
            OnStop();
        }

        protected override void OnSessionChange(SessionChangeDescription changeDescription)
        {
            Log("session change reason=" + changeDescription.Reason + " session=" + changeDescription.SessionId);
            if (timer != null) timer.Change(250, 5000);
        }

        private void EnsureWorker()
        {
            lock (sync)
            {
                try
                {
                    int activeSessionId = NativeMethods.FindActiveSessionId();
                    if (activeSessionId < 0)
                    {
                        StopWorker("no active interactive session");
                        StopBridge("no active interactive session");
                        return;
                    }

                    EnsureBridge(activeSessionId);

                    if (workerProcessId > 0 && workerSessionId == activeSessionId && IsProcessAlive(workerProcessId))
                    {
                        return;
                    }

                    StopWorker("active session changed or worker exited");
                    workerProcessId = LaunchWorker(activeSessionId);
                    workerSessionId = activeSessionId;
                    Log("worker launched pid=" + workerProcessId + " session=" + workerSessionId);
                }
                catch (Exception error)
                {
                    Log("worker ensure failed: " + error.Message);
                }
            }
        }

        private int LaunchWorker(int sessionId)
        {
            string agentRoot = ReadRequiredSetting("AgentRoot");
            string nodePath = ReadRequiredSetting("NodePath");
            string supervisor = Path.Combine(agentRoot, "agent-supervisor.ps1");
            string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), @"System32\WindowsPowerShell\v1.0\powershell.exe");

            if (!File.Exists(supervisor))
            {
                throw new FileNotFoundException("agent-supervisor.ps1 not found", supervisor);
            }
            if (!File.Exists(nodePath))
            {
                throw new FileNotFoundException("Node.js not found", nodePath);
            }

            IntPtr token = IntPtr.Zero;
            IntPtr environment = IntPtr.Zero;
            NativeMethods.PROCESS_INFORMATION processInfo = new NativeMethods.PROCESS_INFORMATION();
            try
            {
                if (!NativeMethods.WTSQueryUserToken((uint)sessionId, out token))
                {
                    throw new InvalidOperationException("WTSQueryUserToken failed: " + Marshal.GetLastWin32Error());
                }
                if (!NativeMethods.CreateEnvironmentBlock(out environment, token, false))
                {
                    throw new InvalidOperationException("CreateEnvironmentBlock failed: " + Marshal.GetLastWin32Error());
                }

                string command = Quote(powershell)
                    + " -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " + Quote(supervisor)
                    + " -AgentRoot " + Quote(agentRoot)
                    + " -NodePath " + Quote(nodePath)
                    + " -InstanceName broker";
                var startupInfo = new NativeMethods.STARTUPINFO
                {
                    cb = Marshal.SizeOf(typeof(NativeMethods.STARTUPINFO)),
                    lpDesktop = @"winsta0\default",
                    dwFlags = 1,
                    wShowWindow = 0,
                };

                bool created = NativeMethods.CreateProcessAsUser(
                    token,
                    powershell,
                    new StringBuilder(command),
                    IntPtr.Zero,
                    IntPtr.Zero,
                    false,
                    NativeMethods.CREATE_UNICODE_ENVIRONMENT | NativeMethods.CREATE_NO_WINDOW,
                    environment,
                    agentRoot,
                    ref startupInfo,
                    out processInfo
                );
                if (!created)
                {
                    throw new InvalidOperationException("CreateProcessAsUser failed: " + Marshal.GetLastWin32Error());
                }
                return processInfo.dwProcessId;
            }
            finally
            {
                if (processInfo.hThread != IntPtr.Zero) NativeMethods.CloseHandle(processInfo.hThread);
                if (processInfo.hProcess != IntPtr.Zero) NativeMethods.CloseHandle(processInfo.hProcess);
                if (environment != IntPtr.Zero) NativeMethods.DestroyEnvironmentBlock(environment);
                if (token != IntPtr.Zero) NativeMethods.CloseHandle(token);
            }
        }

        private void EnsureBridge(int sessionId)
        {
            if (bridgeProcessId > 0 && bridgeSessionId == sessionId && IsProcessAlive(bridgeProcessId))
            {
                return;
            }

            StopBridge("active session changed or bridge exited");
            bridgeProcessId = LaunchBridge(sessionId);
            bridgeSessionId = sessionId;
            Log("secure desktop bridge launched pid=" + bridgeProcessId + " session=" + bridgeSessionId);
        }

        private int LaunchBridge(int sessionId)
        {
            string exe = Process.GetCurrentProcess().MainModule.FileName;
            return LaunchProcessAsSystemInSession(
                sessionId,
                exe,
                Quote(exe) + " --bridge " + sessionId,
                Path.GetDirectoryName(exe)
            );
        }

        private void StopWorker(string reason)
        {
            if (workerProcessId <= 0)
            {
                workerSessionId = -1;
                return;
            }
            try
            {
                using (Process killer = Process.Start(new ProcessStartInfo
                {
                    FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe"),
                    Arguments = "/PID " + workerProcessId + " /T /F",
                    CreateNoWindow = true,
                    UseShellExecute = false,
                }))
                {
                    if (killer != null) killer.WaitForExit(5000);
                }
            }
            catch (Exception error)
            {
                Log("worker stop failed: " + error.Message);
            }
            Log("worker stopped pid=" + workerProcessId + " reason=" + reason);
            workerProcessId = 0;
            workerSessionId = -1;
        }

        private void StopBridge(string reason)
        {
            if (bridgeProcessId <= 0)
            {
                bridgeSessionId = -1;
                return;
            }
            StopProcessTree(bridgeProcessId);
            Log("secure desktop bridge stopped pid=" + bridgeProcessId + " reason=" + reason);
            bridgeProcessId = 0;
            bridgeSessionId = -1;
        }

        private static void StopProcessTree(int processId)
        {
            try
            {
                using (Process killer = Process.Start(new ProcessStartInfo
                {
                    FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe"),
                    Arguments = "/PID " + processId + " /T /F",
                    CreateNoWindow = true,
                    UseShellExecute = false,
                }))
                {
                    if (killer != null) killer.WaitForExit(5000);
                }
            }
            catch (Exception error)
            {
                Log("process stop failed pid=" + processId + ": " + error.Message);
            }
        }

        private static int LaunchProcessAsSystemInSession(int sessionId, string application, string command, string workingDirectory)
        {
            IntPtr processToken = IntPtr.Zero;
            IntPtr primaryToken = IntPtr.Zero;
            IntPtr environment = IntPtr.Zero;
            NativeMethods.PROCESS_INFORMATION processInfo = new NativeMethods.PROCESS_INFORMATION();
            try
            {
                if (!NativeMethods.OpenProcessToken(
                    NativeMethods.GetCurrentProcess(),
                    NativeMethods.TOKEN_ASSIGN_PRIMARY
                        | NativeMethods.TOKEN_DUPLICATE
                        | NativeMethods.TOKEN_QUERY
                        | NativeMethods.TOKEN_ADJUST_DEFAULT
                        | NativeMethods.TOKEN_ADJUST_SESSIONID,
                    out processToken
                ))
                {
                    throw new InvalidOperationException("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
                }
                if (!NativeMethods.DuplicateTokenEx(
                    processToken,
                    NativeMethods.MAXIMUM_ALLOWED,
                    IntPtr.Zero,
                    NativeMethods.SECURITY_IMPERSONATION_LEVEL.SecurityImpersonation,
                    NativeMethods.TOKEN_TYPE.TokenPrimary,
                    out primaryToken
                ))
                {
                    throw new InvalidOperationException("DuplicateTokenEx failed: " + Marshal.GetLastWin32Error());
                }
                if (!NativeMethods.SetTokenInformation(
                    primaryToken,
                    NativeMethods.TOKEN_INFORMATION_CLASS.TokenSessionId,
                    ref sessionId,
                    Marshal.SizeOf(typeof(int))
                ))
                {
                    throw new InvalidOperationException("SetTokenInformation(TokenSessionId) failed: " + Marshal.GetLastWin32Error());
                }
                if (!NativeMethods.CreateEnvironmentBlock(out environment, primaryToken, false))
                {
                    throw new InvalidOperationException("CreateEnvironmentBlock failed: " + Marshal.GetLastWin32Error());
                }

                var startupInfo = new NativeMethods.STARTUPINFO
                {
                    cb = Marshal.SizeOf(typeof(NativeMethods.STARTUPINFO)),
                    lpDesktop = @"winsta0\default",
                    dwFlags = 1,
                    wShowWindow = 0,
                };
                bool created = NativeMethods.CreateProcessAsUser(
                    primaryToken,
                    application,
                    new StringBuilder(command),
                    IntPtr.Zero,
                    IntPtr.Zero,
                    false,
                    NativeMethods.CREATE_UNICODE_ENVIRONMENT | NativeMethods.CREATE_NO_WINDOW,
                    environment,
                    workingDirectory,
                    ref startupInfo,
                    out processInfo
                );
                if (!created)
                {
                    throw new InvalidOperationException("CreateProcessAsUser(system/session) failed: " + Marshal.GetLastWin32Error());
                }
                return processInfo.dwProcessId;
            }
            finally
            {
                if (processInfo.hThread != IntPtr.Zero) NativeMethods.CloseHandle(processInfo.hThread);
                if (processInfo.hProcess != IntPtr.Zero) NativeMethods.CloseHandle(processInfo.hProcess);
                if (environment != IntPtr.Zero) NativeMethods.DestroyEnvironmentBlock(environment);
                if (primaryToken != IntPtr.Zero) NativeMethods.CloseHandle(primaryToken);
                if (processToken != IntPtr.Zero) NativeMethods.CloseHandle(processToken);
            }
        }

        private static bool IsProcessAlive(int processId)
        {
            try
            {
                return !Process.GetProcessById(processId).HasExited;
            }
            catch
            {
                return false;
            }
        }

        private static string Quote(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }

        private static string ReadRequiredSetting(string name)
        {
            using (RegistryKey key = Registry.LocalMachine.OpenSubKey(RegistryPath))
            {
                string value = key == null ? null : key.GetValue(name) as string;
                if (string.IsNullOrWhiteSpace(value))
                {
                    throw new InvalidOperationException("Missing broker setting " + name);
                }
                return Path.GetFullPath(value);
            }
        }

        private static string LogPath()
        {
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "DeviceSnapshotCenter");
            Directory.CreateDirectory(root);
            return Path.Combine(root, "broker.log");
        }

        internal static void Log(string message)
        {
            try
            {
                File.AppendAllText(LogPath(), "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] " + message + Environment.NewLine);
            }
            catch { }
        }

        public static string Diagnose()
        {
            return "active_session=" + NativeMethods.FindActiveSessionId()
                + " agent_root=" + ReadRequiredSetting("AgentRoot")
                + " node_path=" + ReadRequiredSetting("NodePath");
        }
    }

    internal sealed class SecureDesktopBridge
    {
        private readonly int sessionId;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public SecureDesktopBridge(int sessionId)
        {
            this.sessionId = sessionId;
        }

        public void Run()
        {
            BrokerService.Log("secure desktop bridge listening session=" + sessionId);
            while (true)
            {
                try
                {
                    using (var pipe = CreatePipe())
                    {
                        pipe.WaitForConnection();
                        Handle(pipe);
                    }
                }
                catch (Exception error)
                {
                    BrokerService.Log("secure desktop bridge error: " + error.Message);
                    Thread.Sleep(500);
                }
            }
        }

        private NamedPipeServerStream CreatePipe()
        {
            var security = new PipeSecurity();
            security.AddAccessRule(new PipeAccessRule(
                new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                PipeAccessRights.FullControl,
                AccessControlType.Allow
            ));
            security.AddAccessRule(new PipeAccessRule(
                new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                PipeAccessRights.FullControl,
                AccessControlType.Allow
            ));
            security.AddAccessRule(new PipeAccessRule(
                new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
                PipeAccessRights.ReadWrite | PipeAccessRights.CreateNewInstance,
                AccessControlType.Allow
            ));
            return new NamedPipeServerStream(
                PipeName(),
                PipeDirection.InOut,
                8,
                PipeTransmissionMode.Byte,
                PipeOptions.None,
                1 << 20,
                1 << 20,
                security
            );
        }

        private string PipeName()
        {
            return "DeviceSnapshotSecureBridge-" + sessionId;
        }

        private void Handle(Stream stream)
        {
            using (var reader = new StreamReader(stream, Encoding.UTF8, false, 4096, true))
            using (var writer = new StreamWriter(stream, new UTF8Encoding(false), 4096, true) { AutoFlush = true })
            {
                string line = reader.ReadLine();
                if (string.IsNullOrWhiteSpace(line))
                {
                    return;
                }
                var request = json.Deserialize<Dictionary<string, object>>(line);
                writer.WriteLine(json.Serialize(Dispatch(request)));
            }
        }

        private Dictionary<string, object> Dispatch(Dictionary<string, object> request)
        {
            try
            {
                string action = Value<string>(request, "action", "status");
                switch (action)
                {
                    case "status":
                        return Ok(new Dictionary<string, object>
                        {
                            { "sessionId", sessionId },
                            { "pipe", PipeName() },
                            { "desktop", OnInputDesktop(_ => DesktopName()) },
                            { "screen", ScreenInfo() },
                        });
                    case "capture":
                        return Capture();
                    case "click":
                        return Click(request);
                    case "pointer":
                        return Pointer(request);
                    default:
                        return Fail("Unsupported bridge action: " + action);
                }
            }
            catch (Exception error)
            {
                return Fail(error.Message);
            }
        }

        private Dictionary<string, object> Capture()
        {
            return OnInputDesktop(_ =>
            {
                Rectangle bounds = VirtualScreenBounds();
                using (var bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
                using (Graphics graphics = Graphics.FromImage(bitmap))
                using (var output = new MemoryStream())
                {
                    graphics.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
                    SaveJpeg(bitmap, output, 72L);
                    return Ok(new Dictionary<string, object>
                    {
                        { "mimeType", "image/jpeg" },
                        { "bytes", output.Length },
                        { "base64", Convert.ToBase64String(output.ToArray()) },
                        { "screen", ScreenInfo() },
                        { "desktop", DesktopName() },
                        { "capturedAt", DateTime.UtcNow.ToString("o") },
                    });
                }
            });
        }

        private Dictionary<string, object> Click(Dictionary<string, object> request)
        {
            return OnInputDesktop(_ =>
            {
                Rectangle bounds = VirtualScreenBounds();
                int x = Clamp(Value<int>(request, "x", bounds.Left), bounds.Left, bounds.Right - 1);
                int y = Clamp(Value<int>(request, "y", bounds.Top), bounds.Top, bounds.Bottom - 1);
                string button = Value<string>(request, "button", "left");
                bool doubleClick = Value<bool>(request, "double", false);
                NativeMethods.SetCursorPos(x, y);
                MouseButton(button, true);
                MouseButton(button, false);
                if (doubleClick)
                {
                    Thread.Sleep(80);
                    MouseButton(button, true);
                    MouseButton(button, false);
                }
                return Ok(new Dictionary<string, object>
                {
                    { "x", x },
                    { "y", y },
                    { "button", button },
                    { "double", doubleClick },
                    { "desktop", DesktopName() },
                    { "clickedAt", DateTime.UtcNow.ToString("o") },
                    { "screenSize", ScreenInfo() },
                });
            });
        }

        private Dictionary<string, object> Pointer(Dictionary<string, object> request)
        {
            return OnInputDesktop(_ =>
            {
                var events = request.ContainsKey("events") ? request["events"] as ArrayList : null;
                if (events == null)
                {
                    return Fail("events is required");
                }
                int processed = 0;
                foreach (object item in events)
                {
                    var evt = item as Dictionary<string, object>;
                    if (evt == null) continue;
                    string type = Value<string>(evt, "type", "");
                    string button = Value<string>(evt, "button", "left");
                    if (type == "move" || type == "down" || type == "up")
                    {
                        NativeMethods.SetCursorPos(Value<int>(evt, "x", 0), Value<int>(evt, "y", 0));
                    }
                    if (type == "down") MouseButton(button, true);
                    if (type == "up") MouseButton(button, false);
                    if (type == "wheel")
                    {
                        int deltaY = Value<int>(evt, "deltaY", 0);
                        if (deltaY != 0) NativeMethods.mouse_event(NativeMethods.MOUSEEVENTF_WHEEL, 0, 0, -deltaY * 120, UIntPtr.Zero);
                    }
                    processed++;
                }
                return Ok(new Dictionary<string, object>
                {
                    { "processed", processed },
                    { "desktop", DesktopName() },
                    { "screenSize", ScreenInfo() },
                });
            });
        }

        private T OnInputDesktop<T>(Func<IntPtr, T> action)
        {
            T result = default(T);
            Exception failure = null;
            var thread = new Thread(() =>
            {
                IntPtr desktop = IntPtr.Zero;
                try
                {
                    desktop = NativeMethods.OpenInputDesktop(0, false, NativeMethods.DESKTOP_ALL_ACCESS);
                    if (desktop == IntPtr.Zero)
                    {
                        throw new InvalidOperationException("OpenInputDesktop failed: " + Marshal.GetLastWin32Error());
                    }
                    bool switched = false;
                    int switchError = 0;
                    for (int attempt = 0; attempt < 4; attempt++)
                    {
                        if (NativeMethods.SetThreadDesktop(desktop))
                        {
                            switched = true;
                            break;
                        }
                        switchError = Marshal.GetLastWin32Error();
                        if (switchError != NativeMethods.ERROR_BUSY)
                        {
                            break;
                        }
                        Thread.Sleep(75 * (attempt + 1));
                    }
                    if (!switched)
                    {
                        if (switchError != NativeMethods.ERROR_BUSY)
                        {
                            throw new InvalidOperationException("SetThreadDesktop failed: " + switchError);
                        }
                        BrokerService.Log("secure desktop bridge continuing after SetThreadDesktop busy session=" + sessionId);
                    }
                    result = action(desktop);
                }
                catch (Exception error)
                {
                    failure = error;
                }
                finally
                {
                    if (desktop != IntPtr.Zero) NativeMethods.CloseDesktop(desktop);
                }
            });
            thread.Start();
            thread.Join();
            if (failure != null) throw failure;
            return result;
        }

        private Dictionary<string, object> ScreenInfo()
        {
            Rectangle bounds = VirtualScreenBounds();
            return new Dictionary<string, object>
            {
                { "width", bounds.Width },
                { "height", bounds.Height },
                { "left", bounds.Left },
                { "top", bounds.Top },
            };
        }

        private Rectangle VirtualScreenBounds()
        {
            int left = NativeMethods.GetSystemMetrics(NativeMethods.SM_XVIRTUALSCREEN);
            int top = NativeMethods.GetSystemMetrics(NativeMethods.SM_YVIRTUALSCREEN);
            int width = NativeMethods.GetSystemMetrics(NativeMethods.SM_CXVIRTUALSCREEN);
            int height = NativeMethods.GetSystemMetrics(NativeMethods.SM_CYVIRTUALSCREEN);
            if (width <= 0 || height <= 0)
            {
                width = NativeMethods.GetSystemMetrics(NativeMethods.SM_CXSCREEN);
                height = NativeMethods.GetSystemMetrics(NativeMethods.SM_CYSCREEN);
                left = 0;
                top = 0;
            }
            return new Rectangle(left, top, width, height);
        }

        private string DesktopName()
        {
            IntPtr desktop = NativeMethods.OpenInputDesktop(0, false, NativeMethods.DESKTOP_READOBJECTS);
            if (desktop == IntPtr.Zero) return "";
            try
            {
                int needed;
                NativeMethods.GetUserObjectInformation(desktop, NativeMethods.UOI_NAME, IntPtr.Zero, 0, out needed);
                if (needed <= 0) return "";
                IntPtr buffer = Marshal.AllocHGlobal(needed);
                try
                {
                    if (!NativeMethods.GetUserObjectInformation(desktop, NativeMethods.UOI_NAME, buffer, needed, out needed))
                    {
                        return "";
                    }
                    return Marshal.PtrToStringUni(buffer) ?? "";
                }
                finally
                {
                    Marshal.FreeHGlobal(buffer);
                }
            }
            finally
            {
                NativeMethods.CloseDesktop(desktop);
            }
        }

        private static void SaveJpeg(Bitmap bitmap, Stream output, long quality)
        {
            ImageCodecInfo codec = null;
            foreach (ImageCodecInfo candidate in ImageCodecInfo.GetImageEncoders())
            {
                if (candidate.MimeType == "image/jpeg")
                {
                    codec = candidate;
                    break;
                }
            }
            if (codec == null)
            {
                bitmap.Save(output, ImageFormat.Jpeg);
                return;
            }
            using (var parameters = new EncoderParameters(1))
            {
                parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                bitmap.Save(output, codec, parameters);
            }
        }

        private void MouseButton(string button, bool down)
        {
            uint flag;
            switch (button)
            {
                case "right":
                    flag = down ? NativeMethods.MOUSEEVENTF_RIGHTDOWN : NativeMethods.MOUSEEVENTF_RIGHTUP;
                    break;
                case "middle":
                    flag = down ? NativeMethods.MOUSEEVENTF_MIDDLEDOWN : NativeMethods.MOUSEEVENTF_MIDDLEUP;
                    break;
                default:
                    flag = down ? NativeMethods.MOUSEEVENTF_LEFTDOWN : NativeMethods.MOUSEEVENTF_LEFTUP;
                    break;
            }
            NativeMethods.mouse_event(flag, 0, 0, 0, UIntPtr.Zero);
        }

        private static Dictionary<string, object> Ok(Dictionary<string, object> data)
        {
            data["ok"] = true;
            return data;
        }

        private static Dictionary<string, object> Fail(string error)
        {
            return new Dictionary<string, object> { { "ok", false }, { "error", error } };
        }

        private static int Clamp(int value, int min, int max)
        {
            return Math.Max(min, Math.Min(max, value));
        }

        private static T Value<T>(Dictionary<string, object> data, string key, T fallback)
        {
            if (!data.ContainsKey(key) || data[key] == null)
            {
                return fallback;
            }
            try
            {
                return (T)Convert.ChangeType(data[key], typeof(T));
            }
            catch
            {
                return fallback;
            }
        }
    }

    internal static class NativeMethods
    {
        internal const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        internal const uint CREATE_NO_WINDOW = 0x08000000;
        internal const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
        internal const uint TOKEN_DUPLICATE = 0x0002;
        internal const uint TOKEN_QUERY = 0x0008;
        internal const uint TOKEN_ADJUST_DEFAULT = 0x0080;
        internal const uint TOKEN_ADJUST_SESSIONID = 0x0100;
        internal const uint MAXIMUM_ALLOWED = 0x02000000;
        internal const int SM_CXSCREEN = 0;
        internal const int SM_CYSCREEN = 1;
        internal const int SM_XVIRTUALSCREEN = 76;
        internal const int SM_YVIRTUALSCREEN = 77;
        internal const int SM_CXVIRTUALSCREEN = 78;
        internal const int SM_CYVIRTUALSCREEN = 79;
        internal const int UOI_NAME = 2;
        internal const uint DESKTOP_READOBJECTS = 0x0001;
        internal const uint DESKTOP_ALL_ACCESS = 0x01ff;
        internal const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        internal const uint MOUSEEVENTF_LEFTUP = 0x0004;
        internal const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        internal const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        internal const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        internal const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        internal const uint MOUSEEVENTF_WHEEL = 0x0800;
        internal const int ERROR_BUSY = 170;
        private static readonly IntPtr WTS_CURRENT_SERVER_HANDLE = IntPtr.Zero;

        internal enum SECURITY_IMPERSONATION_LEVEL
        {
            SecurityAnonymous,
            SecurityIdentification,
            SecurityImpersonation,
            SecurityDelegation,
        }

        internal enum TOKEN_TYPE
        {
            TokenPrimary = 1,
            TokenImpersonation,
        }

        internal enum TOKEN_INFORMATION_CLASS
        {
            TokenUser = 1,
            TokenGroups,
            TokenPrivileges,
            TokenOwner,
            TokenPrimaryGroup,
            TokenDefaultDacl,
            TokenSource,
            TokenType,
            TokenImpersonationLevel,
            TokenStatistics,
            TokenRestrictedSids,
            TokenSessionId,
        }

        internal enum WTS_CONNECTSTATE_CLASS
        {
            WTSActive,
            WTSConnected,
            WTSConnectQuery,
            WTSShadow,
            WTSDisconnected,
            WTSIdle,
            WTSListen,
            WTSReset,
            WTSDown,
            WTSInit,
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct WTS_SESSION_INFO
        {
            internal int SessionId;
            internal IntPtr pWinStationName;
            internal WTS_CONNECTSTATE_CLASS State;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct STARTUPINFO
        {
            internal int cb;
            internal string lpReserved;
            internal string lpDesktop;
            internal string lpTitle;
            internal int dwX;
            internal int dwY;
            internal int dwXSize;
            internal int dwYSize;
            internal int dwXCountChars;
            internal int dwYCountChars;
            internal int dwFillAttribute;
            internal int dwFlags;
            internal short wShowWindow;
            internal short cbReserved2;
            internal IntPtr lpReserved2;
            internal IntPtr hStdInput;
            internal IntPtr hStdOutput;
            internal IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct PROCESS_INFORMATION
        {
            internal IntPtr hProcess;
            internal IntPtr hThread;
            internal int dwProcessId;
            internal int dwThreadId;
        }

        [DllImport("wtsapi32.dll", SetLastError = true)]
        internal static extern bool WTSQueryUserToken(uint sessionId, out IntPtr token);

        [DllImport("wtsapi32.dll", SetLastError = true)]
        private static extern bool WTSEnumerateSessions(IntPtr server, int reserved, int version, out IntPtr sessionInfo, out int count);

        [DllImport("wtsapi32.dll")]
        private static extern void WTSFreeMemory(IntPtr memory);

        [DllImport("userenv.dll", SetLastError = true)]
        internal static extern bool CreateEnvironmentBlock(out IntPtr environment, IntPtr token, bool inherit);

        [DllImport("userenv.dll")]
        internal static extern bool DestroyEnvironmentBlock(IntPtr environment);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern bool CreateProcessAsUser(
            IntPtr token,
            string applicationName,
            StringBuilder commandLine,
            IntPtr processAttributes,
            IntPtr threadAttributes,
            bool inheritHandles,
            uint creationFlags,
            IntPtr environment,
            string currentDirectory,
            ref STARTUPINFO startupInfo,
            out PROCESS_INFORMATION processInformation
        );

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll")]
        internal static extern IntPtr GetCurrentProcess();

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool OpenProcessToken(
            IntPtr processHandle,
            uint desiredAccess,
            out IntPtr tokenHandle
        );

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool DuplicateTokenEx(
            IntPtr existingToken,
            uint desiredAccess,
            IntPtr tokenAttributes,
            SECURITY_IMPERSONATION_LEVEL impersonationLevel,
            TOKEN_TYPE tokenType,
            out IntPtr newToken
        );

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool SetTokenInformation(
            IntPtr token,
            TOKEN_INFORMATION_CLASS tokenInformationClass,
            ref int tokenInformation,
            int tokenInformationLength
        );

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint desiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool SetThreadDesktop(IntPtr desktop);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool CloseDesktop(IntPtr desktop);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern bool GetUserObjectInformation(
            IntPtr handle,
            int index,
            IntPtr info,
            int length,
            out int needed
        );

        [DllImport("user32.dll")]
        internal static extern int GetSystemMetrics(int index);

        [DllImport("user32.dll")]
        internal static extern bool SetCursorPos(int x, int y);

        [DllImport("user32.dll")]
        internal static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extraInfo);

        internal static int FindActiveSessionId()
        {
            IntPtr memory = IntPtr.Zero;
            try
            {
                int count;
                if (!WTSEnumerateSessions(WTS_CURRENT_SERVER_HANDLE, 0, 1, out memory, out count))
                {
                    return -1;
                }
                int size = Marshal.SizeOf(typeof(WTS_SESSION_INFO));
                for (int index = 0; index < count; index++)
                {
                    var session = (WTS_SESSION_INFO)Marshal.PtrToStructure(
                        IntPtr.Add(memory, index * size),
                        typeof(WTS_SESSION_INFO)
                    );
                    if (session.State == WTS_CONNECTSTATE_CLASS.WTSActive)
                    {
                        return session.SessionId;
                    }
                }
                return -1;
            }
            finally
            {
                if (memory != IntPtr.Zero) WTSFreeMemory(memory);
            }
        }
    }
}
