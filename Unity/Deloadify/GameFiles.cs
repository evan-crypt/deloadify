using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using UnityEngine;

namespace Deloadify
{
    [Serializable]
    public class FileCheck
    {
        public string name;
        public long size;
        public List<string> hashes = new List<string>();
    }

    static class GameFiles
    {
        const int Chunk = 1048576;

        public static string Folder =>
            Application.persistentDataPath.Replace("/Android/data/", "/Android/obb/").Replace("/files", "");

        public static List<FileCheck> Check(string folder, int[] seeds)
        {
            var files = new List<FileCheck>();
            if (seeds == null || !folder.Contains("/Android/obb/") || !Directory.Exists(folder)) return files;
            foreach (var path in Directory.GetFiles(folder, "*.obb")) files.Add(Read(path, seeds));
            return files;
        }

        static FileCheck Read(string path, int[] seeds)
        {
            var file = new FileCheck { name = Path.GetFileName(path) };
            try
            {
                using (var stream = File.OpenRead(path))
                using (var sha = SHA256.Create())
                {
                    file.size = stream.Length;
                    var count = (file.size + Chunk - 1) / Chunk;
                    if (count == 0) return file;
                    var data = new byte[Chunk];
                    foreach (var seed in seeds)
                    {
                        stream.Position = seed % count * Chunk;
                        file.hashes.Add(Convert.ToBase64String(sha.ComputeHash(data, 0, Fill(stream, data))));
                    }
                }
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
                file.hashes.Clear();
            }
            return file;
        }

        static int Fill(Stream stream, byte[] data)
        {
            var used = 0;
            while (used < data.Length)
            {
                var count = stream.Read(data, used, data.Length - used);
                if (count == 0) break;
                used += count;
            }
            return used;
        }
    }
}
