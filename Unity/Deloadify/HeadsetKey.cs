using System;
using System.Threading.Tasks;
using UnityEngine;

namespace Deloadify
{
    static class HeadsetKey
    {
#if UNITY_ANDROID && !UNITY_EDITOR
        static AndroidJavaClass plugin;

        public static Task<string> Get() => Run("get");

        public static Task<string> Sign(string text) => Run("sign", text);

        static async Task<string> Run(string method, params object[] values)
        {
            try
            {
                if (plugin == null) plugin = new AndroidJavaClass("com.deloadify.HeadsetKey");
                return await Task.Run(() => Call(method, values));
            }
            catch (AndroidJavaException error)
            {
                Debug.LogWarning("Deloadify: headset key failed: " + error.Message);
                throw new ApiException(0, "key");
            }
        }

        static string Call(string method, object[] values)
        {
            AndroidJNI.AttachCurrentThread();
            try
            {
                return plugin.CallStatic<string>(method, values);
            }
            finally
            {
                AndroidJNI.DetachCurrentThread();
            }
        }
#else
        public static Task<string> Get() => Task.FromResult("");

        public static Task<string> Sign(string text) => Task.FromResult("");
#endif
    }
}
