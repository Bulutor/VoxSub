using System;
using System.Diagnostics;
using System.IO;

internal static class VoxSubLauncher
{
    [STAThread]
    private static void Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string appDir = Path.Combine(dir, "app");
        string app = Path.Combine(appDir, "VoxSub.exe");
        if (!File.Exists(app))
        {
            appDir = dir;
            app = Path.Combine(dir, "VoxSubApp.exe");
        }

        var start = new ProcessStartInfo(app)
        {
            WorkingDirectory = appDir,
            UseShellExecute = false,
        };
        // Chromium's sandbox fails to start in several Windows profiles; the app
        // already sets BrowserWindow.sandbox=false, so this only affects the
        // outer process and keeps the existing security model.
        start.Arguments = "--no-sandbox";
        start.EnvironmentVariables["VOXSUB_DATA_DIR"] = Path.Combine(dir, ".voxsub-data");
        start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        foreach (string arg in args)
        {
            start.Arguments += " " + Quote(arg);
        }
        Process.Start(start);
    }

    private static string Quote(string value)
    {
        if (string.IsNullOrEmpty(value)) return "\"\"";
        if (value.IndexOf(' ') < 0 && value.IndexOf('\t') < 0) return value;
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }
}
