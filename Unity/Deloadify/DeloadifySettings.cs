using UnityEngine;

namespace Deloadify
{
    public class DeloadifySettings : ScriptableObject
    {
        public const string FileName = "DeloadifySettings";

        public string serverUrl = "";

        static DeloadifySettings loaded;

        public static DeloadifySettings Load()
        {
            if (loaded == null) loaded = Resources.Load<DeloadifySettings>(FileName);
            return loaded;
        }
    }
}
