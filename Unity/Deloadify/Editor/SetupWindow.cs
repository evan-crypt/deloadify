using System.IO;
using TMPro;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Deloadify
{
    public class SetupWindow : EditorWindow
    {
        const string Folder = "Assets/Resources";
        const string Key = "Deloadify.DevKey";

        DeloadifySettings settings;
        string nextScene = "";

        [MenuItem("Deloadify/Setup")]
        static void Open()
        {
            GetWindow<SetupWindow>("Deloadify").minSize = new Vector2(420, 260);
        }

        void OnEnable()
        {
            var path = Folder + "/" + DeloadifySettings.FileName + ".asset";
            settings = AssetDatabase.LoadAssetAtPath<DeloadifySettings>(path);
            if (settings != null) return;
            Directory.CreateDirectory(Folder);
            settings = CreateInstance<DeloadifySettings>();
            AssetDatabase.CreateAsset(settings, path);
            AssetDatabase.SaveAssets();
        }

        void OnGUI()
        {
            EditorGUILayout.LabelField("Server", EditorStyles.boldLabel);
            EditorGUI.BeginChangeCheck();
            var url = EditorGUILayout.TextField("Server URL", settings.serverUrl);
            if (EditorGUI.EndChangeCheck())
            {
                settings.serverUrl = url.Trim();
                EditorUtility.SetDirty(settings);
                AssetDatabase.SaveAssets();
            }

            EditorGUI.BeginChangeCheck();
            var key = EditorGUILayout.PasswordField("DEV_KEY", EditorPrefs.GetString(Key, ""));
            if (EditorGUI.EndChangeCheck()) EditorPrefs.SetString(Key, key.Trim());
            EditorGUILayout.HelpBox("DEV_KEY stays on this computer and is never put in your build.", MessageType.Info);

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("Loading screen", EditorStyles.boldLabel);
            nextScene = EditorGUILayout.TextField("Scene to load after", nextScene);
            using (new EditorGUI.DisabledScope(string.IsNullOrWhiteSpace(nextScene)))
            {
                if (GUILayout.Button("Add loading screen to open scene")) AddGate(nextScene.Trim());
            }

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("Build", EditorStyles.boldLabel);
            if (GUILayout.Button("Apply release settings")) BuildCheck.Apply();
            foreach (var problem in BuildCheck.Find()) EditorGUILayout.HelpBox(problem, MessageType.Warning);
        }

        static void AddGate(string scene)
        {
            var root = new GameObject("Deloadify Loading Screen", typeof(Canvas), typeof(Gate));
            Undo.RegisterCreatedObjectUndo(root, "Add loading screen");
            root.GetComponent<Canvas>().renderMode = RenderMode.WorldSpace;
            var area = root.GetComponent<RectTransform>();
            area.sizeDelta = new Vector2(1000, 300);
            area.localScale = Vector3.one * 0.002f;
            area.position = new Vector3(0, 1.5f, 2);

            var label = new GameObject("Status", typeof(RectTransform));
            label.transform.SetParent(root.transform, false);
            var text = label.AddComponent<TextMeshProUGUI>();
            text.rectTransform.sizeDelta = area.sizeDelta;
            text.alignment = TextAlignmentOptions.Center;
            text.fontSize = 60;
            text.text = "Loading...";

            var gate = root.GetComponent<Gate>();
            gate.nextScene = scene;
            gate.status = text;
            Selection.activeGameObject = root;
            EditorSceneManager.MarkSceneDirty(root.scene);
        }
    }
}
