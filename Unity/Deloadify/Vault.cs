using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Networking;

namespace Deloadify
{
    public static class Vault
    {
        const int MacSize = 32;
        const int IvSize = 16;

        public static async Task<byte[]> Load(string name)
        {
            if (!Guard.LoggedIn) await Guard.Login();
            var key = Guard.VaultKey;
            if (string.IsNullOrEmpty(key)) throw new InvalidOperationException("CONTENT_KEY is not set on the server.");
            var data = await Read(Application.streamingAssetsPath + "/Deloadify/" + name + ".lock");
            return await Task.Run(() => Open(key, name, data));
        }

        static async Task<byte[]> Read(string path)
        {
            if (!path.Contains("://")) return File.ReadAllBytes(path);
            using (var request = UnityWebRequest.Get(path))
            {
                var done = new TaskCompletionSource<bool>();
                request.SendWebRequest().completed += _ => done.TrySetResult(true);
                await done.Task;
                if (request.result != UnityWebRequest.Result.Success) throw new FileNotFoundException(path);
                return request.downloadHandler.data;
            }
        }

        internal static byte[] Open(string key, string name, byte[] data)
        {
            var secret = FromHex(key);
            if (data.Length < MacSize + IvSize * 2) throw new CryptographicException("Locked file is damaged.");
            var title = Encoding.UTF8.GetBytes(name + "\n");
            var signed = new byte[title.Length + data.Length - MacSize];
            Buffer.BlockCopy(title, 0, signed, 0, title.Length);
            Buffer.BlockCopy(data, MacSize, signed, title.Length, data.Length - MacSize);
            var mac = Hash(Hash(secret, Encoding.UTF8.GetBytes("check")), signed);
            var wrong = 0;
            for (var i = 0; i < MacSize; i++) wrong |= mac[i] ^ data[i];
            if (wrong != 0) throw new CryptographicException("Locked file was changed or is for another version.");

            var iv = new byte[IvSize];
            Buffer.BlockCopy(data, MacSize, iv, 0, IvSize);
            using (var aes = Aes.Create())
            using (var open = aes.CreateDecryptor(Hash(secret, Encoding.UTF8.GetBytes("lock")), iv))
            {
                var start = MacSize + IvSize;
                return open.TransformFinalBlock(data, start, data.Length - start);
            }
        }

        static byte[] Hash(byte[] key, byte[] data)
        {
            using (var hmac = new HMACSHA256(key)) return hmac.ComputeHash(data);
        }

        static byte[] FromHex(string text)
        {
            var data = new byte[text.Length / 2];
            for (var i = 0; i < data.Length; i++) data[i] = Convert.ToByte(text.Substring(i * 2, 2), 16);
            return data;
        }
    }
}
