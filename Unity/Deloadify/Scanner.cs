using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace Deloadify
{
    [Serializable]
    public class Report
    {
        public int v = 3;
        public string code = "";
        public bool scanned;
        public bool traced;
        public List<string> root = new List<string>();
        public List<string> hooks = new List<string>();
        public List<string> libs = new List<string>();
        public List<string> exec = new List<string>();
        public List<string> patched = new List<string>();
        public List<string> drill = new List<string>();
        public List<string> rules = new List<string>();
        public List<FileCheck> files = new List<FileCheck>();

        public bool IsClean => scanned && !traced
            && root.Count + hooks.Count + libs.Count + exec.Count + patched.Count == 0;
    }

    public static class Scanner
    {
#if UNITY_ANDROID && !UNITY_EDITOR
        [DllImport("__Internal")]
        static extern int dl_scan(string drill, string rules, int deep, byte[] text, int size);
#else
        static int dl_scan(string drill, string rules, int deep, byte[] text, int size) => 0;
#endif

        public static Report Scan(string drill, string rules, bool deep)
        {
            var text = new byte[4096];
            var report = new Report { code = drill };
            report.scanned = dl_scan(drill, rules, deep ? 1 : 0, text, text.Length) == 1;

            var end = Array.IndexOf(text, (byte)0);
            foreach (var line in Encoding.UTF8.GetString(text, 0, Math.Max(end, 0)).Split('\n'))
            {
                var split = line.IndexOf('|');
                if (split > 0) Add(report, line.Substring(0, split), line.Substring(split + 1));
            }
            return report;
        }

        static void Add(Report report, string kind, string value)
        {
            switch (kind)
            {
                case "root": report.root.Add(value); break;
                case "hooks": report.hooks.Add(value); break;
                case "libs": report.libs.Add(value); break;
                case "exec": report.exec.Add(value); break;
                case "patched": report.patched.Add(value); break;
                case "drill": report.drill.Add(value); break;
                case "rule": report.rules.Add(value); break;
                case "traced": report.traced = true; break;
            }
        }
    }
}
