using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace Deloadify
{
    [Serializable]
    public class Report
    {
        public int v = 1;
        public bool scanned;
        public bool traced;
        public List<string> root = new List<string>();
        public List<string> hooks = new List<string>();
        public List<string> libs = new List<string>();
    }

    public static class Scanner
    {
        const int MaxItems = 20;

        static readonly string[] rootFiles =
        {
            "/sbin/su",
            "/su/bin/su",
            "/system/bin/su",
            "/system/xbin/su",
            "/system_ext/bin/su",
            "/vendor/bin/su",
            "/product/bin/su",
            "/data/local/su",
            "/data/local/bin/su",
            "/data/local/xbin/su",
            "/data/local/tmp/su",
            "/system/app/Superuser.apk",
            "/sbin/.magisk",
            "/debug_ramdisk/.magisk",
            "/system/bin/magisk",
            "/system/xbin/magisk",
            "/data/adb/magisk",
            "/data/adb/modules",
            "/data/adb/ksu",
            "/data/adb/ap",
        };

        static readonly string[] hookFiles =
        {
            "frida-agent",
            "frida-gadget",
            "libfrida",
            "libgadget",
            "liblspd",
            "libriru",
            "libzygisk",
            "libxposed",
            "xposedbridge",
            "libsubstrate",
            "libdobby",
            "libsandhook",
            "libwhale",
            "libmelonloader",
            "liblemonloader",
            "libmodloader",
            "libbeatsaber-hook",
            "libscotland2",
        };

        static readonly string[] hookThreads =
        {
            "gum-js-loop",
            "frida-",
            "linjector",
        };

        static readonly string[] writablePaths =
        {
            "/data/adb/",
            "/data/data/",
            "/data/local/",
            "/data/user/",
            "/data/user_de/",
            "/mnt/",
            "/sdcard/",
            "/storage/",
        };

        public static Report Scan()
        {
            var report = new Report();
            try
            {
                report.root.AddRange(rootFiles.Where(path => File.Exists(path) || Directory.Exists(path)));
                ReadMounts(report);
                ReadMaps(report);
                ReadThreads(report);
                report.traced = IsTraced();
                report.scanned = true;
            }
            catch (Exception)
            {
                report.scanned = false;
            }
            return report;
        }

        static void ReadMounts(Report report)
        {
            foreach (var line in File.ReadLines("/proc/self/mounts"))
            {
                var parts = line.Split(' ');
                if (parts.Length < 2) continue;
                if (parts[0] == "magisk" || parts[0] == "KSU" || parts[1].Contains("/.magisk"))
                    Add(report.root, "mount " + parts[1]);
            }
        }

        static void ReadMaps(Report report)
        {
            foreach (var line in File.ReadLines("/proc/self/maps"))
            {
                var start = line.IndexOf('/');
                if (start < 0) continue;
                var path = line.Substring(start);
                var file = path.Substring(path.LastIndexOf('/') + 1).ToLowerInvariant();

                if (hookFiles.Any(file.Contains)) Add(report.hooks, path);

                var access = line.Split(' ')[1];
                if (access.Contains("x") && writablePaths.Any(path.StartsWith)) Add(report.libs, path);
            }
        }

        static void ReadThreads(Report report)
        {
            foreach (var folder in Directory.GetDirectories("/proc/self/task"))
            {
                string name;
                try
                {
                    name = File.ReadAllText(folder + "/comm").Trim();
                }
                catch (IOException)
                {
                    continue;
                }
                if (hookThreads.Any(name.Contains)) Add(report.hooks, "thread " + name);
            }
        }

        static bool IsTraced()
        {
            var line = File.ReadLines("/proc/self/status").First(text => text.StartsWith("TracerPid:"));
            return line.Substring(10).Trim() != "0";
        }

        static void Add(List<string> list, string value)
        {
            if (list.Count < MaxItems && !list.Contains(value))
                list.Add(value.Length > 120 ? value.Substring(0, 120) : value);
        }
    }
}
