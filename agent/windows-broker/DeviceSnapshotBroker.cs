using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;

namespace DeviceSnapshotBroker
{
    internal static class Program
    {
        private static void Main(string[] args)
        {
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
                        return;
                    }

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

        private static void Log(string message)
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

    internal static class NativeMethods
    {
        internal const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        internal const uint CREATE_NO_WINDOW = 0x08000000;
        private static readonly IntPtr WTS_CURRENT_SERVER_HANDLE = IntPtr.Zero;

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
