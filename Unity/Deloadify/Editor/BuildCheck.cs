using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;
#if UNITY_ANDROID
using System.IO;
using UnityEditor.Android;
#endif

namespace Deloadify
{
#if UNITY_ANDROID
    public class KeepKey : IPostGenerateGradleAndroidProject
    {
        public int callbackOrder => 0;

        public void OnPostGenerateGradleAndroidProject(string path)
        {
            const string rule = "-keep class com.deloadify.** { *; }";
            var file = Path.Combine(path, "proguard-unity.txt");
            if (!File.Exists(file) || !File.ReadAllText(file).Contains(rule))
                File.AppendAllText(file, "\n" + rule + "\n");
        }
    }
#endif

    public class BuildCheck : IPreprocessBuildWithReport
    {
        public int callbackOrder => 0;

        public static void Apply()
        {
            FixPlugin();
            var android = NamedBuildTarget.Android;
            PlayerSettings.SetScriptingBackend(android, ScriptingImplementation.IL2CPP);
            PlayerSettings.SetManagedStrippingLevel(android, ManagedStrippingLevel.Low);
            PlayerSettings.Android.targetArchitectures = AndroidArchitecture.ARM64;
            PlayerSettings.Android.forceInternetPermission = true;
            EditorUserBuildSettings.development = false;
            EditorUserBuildSettings.allowDebugging = false;
        }

        static bool FixPlugin()
        {
            var importer = PluginImporter.GetAllImporters()
                .FirstOrDefault(item => item.assetPath.EndsWith("/Plugins/Android/deloadify.c"));
            if (importer == null) return false;
            if (importer.GetCompatibleWithPlatform(BuildTarget.Android)
                && !importer.GetCompatibleWithAnyPlatform()
                && importer.GetPlatformData(BuildTarget.Android, "CPU") == "ARM64") return true;
            importer.SetCompatibleWithAnyPlatform(false);
            importer.SetCompatibleWithEditor(false);
            importer.SetCompatibleWithPlatform(BuildTarget.Android, true);
            importer.SetPlatformData(BuildTarget.Android, "CPU", "ARM64");
            importer.SaveAndReimport();
            return true;
        }

        public static IEnumerable<string> Find()
        {
            var settings = Resources.Load<DeloadifySettings>(DeloadifySettings.FileName);
            if (settings == null || !settings.serverUrl.StartsWith("https://"))
                yield return "Server URL must start with https://";
            if (PlayerSettings.GetScriptingBackend(NamedBuildTarget.Android) != ScriptingImplementation.IL2CPP)
                yield return "Scripting backend must be IL2CPP.";
            if (PlayerSettings.Android.targetArchitectures != AndroidArchitecture.ARM64)
                yield return "Target architecture must be ARM64 only.";
            if (!PlayerSettings.Android.useCustomKeystore)
                yield return "Pick your own keystore in Player Settings > Publishing Settings.";
            if (EditorUserBuildSettings.development)
                yield return "Development Build is on. Turn it off before release.";
        }

        public void OnPreprocessBuild(BuildReport report)
        {
            if (report.summary.platform != BuildTarget.Android) return;
            if (!FixPlugin()) throw new BuildFailedException("Deloadify: Plugins/Android/deloadify.c is missing.");
            var hasKey = PluginImporter.GetAllImporters()
                .Any(item => item.assetPath.EndsWith("/Plugins/Android/HeadsetKey.java"));
            if (!hasKey) throw new BuildFailedException("Deloadify: Plugins/Android/HeadsetKey.java is missing.");
            var problems = Find().ToArray();
            if (problems.Length == 0) return;
            var text = "Deloadify:\n- " + string.Join("\n- ", problems);
            if ((report.summary.options & BuildOptions.Development) == 0) throw new BuildFailedException(text);
            Debug.LogWarning(text);
        }
    }
}
