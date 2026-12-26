using System;
using System.Text;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Networking;

namespace Deloadify
{
    public class ApiException : Exception
    {
        public readonly long Status;
        public readonly string Code;

        public ApiException(long status, string code) : base(code)
        {
            Status = status;
            Code = code;
        }

        public bool Blocked => Status == 403;
    }

    static class Api
    {
        [Serializable]
        class Failure
        {
            public string error;
        }

        public static async Task<T> Post<T>(string path, object body, string token = null, string devKey = null)
        {
            var settings = DeloadifySettings.Load();
            var url = settings == null ? "" : settings.serverUrl.Trim().TrimEnd('/');
            if (!url.StartsWith("https://") && !(Application.isEditor && url.StartsWith("http://")))
                throw new ApiException(0, "no_server");

            var json = body == null ? "{}" : JsonUtility.ToJson(body);
            var call = Guid.NewGuid().ToString("N");
            var sign = token == null ? null : await HeadsetKey.Sign(path + "\n" + call + "\n" + token + "\n" + json);

            using (var request = new UnityWebRequest(url + path, UnityWebRequest.kHttpVerbPOST))
            {
                request.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json));
                request.downloadHandler = new DownloadHandlerBuffer();
                request.timeout = 30;
                request.redirectLimit = 0;
                request.SetRequestHeader("Content-Type", "application/json");
                if (token != null)
                {
                    request.SetRequestHeader("Authorization", "Bearer " + token);
                    request.SetRequestHeader("X-Call", call);
                    if (!string.IsNullOrEmpty(sign)) request.SetRequestHeader("X-Sign", sign);
                }
                if (devKey != null) request.SetRequestHeader("X-Dev-Key", devKey);

                var done = new TaskCompletionSource<bool>();
                request.SendWebRequest().completed += _ => done.TrySetResult(true);
                await done.Task;

                if (request.result == UnityWebRequest.Result.Success)
                    return JsonUtility.FromJson<T>(request.downloadHandler.text);
                throw new ApiException(request.responseCode, ReadCode(request));
            }
        }

        static string ReadCode(UnityWebRequest request)
        {
            if (request.responseCode == 0) return "offline";
            try
            {
                var failure = JsonUtility.FromJson<Failure>(request.downloadHandler.text);
                if (!string.IsNullOrEmpty(failure?.error)) return failure.error;
            }
            catch (ArgumentException)
            {
            }
            return "unavailable";
        }
    }
}
