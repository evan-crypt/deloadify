using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace Deloadify
{
    public class BuildCheck : IPreprocessBuildWithReport
    {
        public int callbackOrder => 0;

        public static void Apply()
        {
            var android = NamedBuildTarget.Android;
            PlayerSettings.SetScriptingBackend(android, ScriptingImplementation.IL2CPP);
            PlayerSettings.SetManagedStrippingLevel(android, ManagedStrippingLevel.Low);
            PlayerSettings.Android.targetArchitectures = AndroidArchitecture.ARM64;
            PlayerSettings.Android.forceInternetPermission = true;
            EditorUserBuildSettings.development = false;
            EditorUserBuildSettings.allowDebugging = false;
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
            var problems = Find().ToArray();
            if (problems.Length == 0) return;
            var text = "Deloadify:\n- " + string.Join("\n- ", problems);
            if ((report.summary.options & BuildOptions.Development) == 0) throw new BuildFailedException(text);
            Debug.LogWarning(text);
        }
    }
}
