using System;
using System.Threading.Tasks;
using TMPro;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Deloadify
{
    public class Gate : MonoBehaviour
    {
        public string nextScene = "";
        public TMP_Text status;
        public float retrySeconds = 10;

        async void Start()
        {
            while (this != null)
            {
                Show("Checking your headset...");
                try
                {
                    await Guard.Login();
                    if (this == null) return;
                    Show("Loading...");
                    SceneManager.LoadSceneAsync(nextScene);
                    return;
                }
                catch (ApiException error)
                {
                    Show(Explain(error.Code));
                    if (error.Blocked) return;
                }
                catch (Exception error)
                {
                    Debug.LogException(error);
                    Show("Something went wrong. Trying again...");
                }
                await Task.Delay(TimeSpan.FromSeconds(retrySeconds));
            }
        }

        void Show(string text)
        {
            if (status != null) status.text = text;
        }

        static string Explain(string code)
        {
            switch (code)
            {
                case "banned": return "This account or headset is banned.";
                case "suspended": return "This account is suspended. Try again in 30 minutes.";
                case "outdated": return "Please update the game to keep playing.";
                case "rejected": return "This headset or game install could not be verified.";
                case "forbidden": return "Editor login refused. Check DEV_KEY in Deloadify > Setup.";
                case "no_server": return "Server URL is missing. Open Deloadify > Setup.";
                case "key":
                case "platform": return "Could not verify your Meta account. Trying again...";
                default: return "Could not reach the server. Trying again...";
            }
        }
    }
}
