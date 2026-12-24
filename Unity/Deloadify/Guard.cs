using System;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using PlayFab;
using UnityEngine;

namespace Deloadify
{
    [Serializable]
    public class Reward
    {
        public string currency;
        public int amount;
        public int balance;
    }

    public class Guard : MonoBehaviour
    {
        [Serializable]
        class Challenge
        {
            public string nonce;
        }

        [Serializable]
        class Proof
        {
            public string nonce;
            public string report;
            public string attestation;
            public string userId;
            public string proof;
        }

        [Serializable]
        class Account
        {
            public string id;
            public string ticket;
            public string entityId;
            public string entityType;
            public string entityToken;
        }

        [Serializable]
        class Session
        {
            public string token;
            public int beatEvery;
            public Account playfab;
        }

        [Serializable]
        class DevName
        {
            public string name;
        }

        [Serializable]
        class Ticket
        {
            public string ticket;
        }

        [Serializable]
        class RewardId
        {
            public string id;
        }

        [Serializable]
        class Players
        {
            public string[] ids;
        }

        [Serializable]
        class DeadPlayers
        {
            public string[] dead;
        }

        public static event Action<string> Kicked;

        public static string PlayerId { get; private set; }
        public static bool LoggedIn => token != null;

        static Guard instance;
        static Task login;
        static string token;
        static string userId;
        static DateTime nextBeat;
        static bool beating;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Clear()
        {
            Kicked = null;
            PlayerId = null;
            instance = null;
            login = null;
            token = null;
            userId = null;
            beating = false;
            nextBeat = DateTime.MaxValue;
        }

        public static Task Login()
        {
            if (login == null || login.IsCompleted) login = StartLogin();
            return login;
        }

        public static async Task<string> GetTicket()
        {
            return (await Call<Ticket>("/v1/ticket", null)).ticket;
        }

        public static Task<Reward> Claim(string id)
        {
            return Call<Reward>("/v1/claim", new RewardId { id = id });
        }

        public static async Task<string[]> GetDead(string[] ids)
        {
            return (await Call<DeadPlayers>("/v1/players", new Players { ids = ids })).dead;
        }

        static async Task StartLogin()
        {
            token = null;
            if (instance == null)
            {
                instance = new GameObject("Deloadify").AddComponent<Guard>();
                DontDestroyOnLoad(instance.gameObject);
            }

            Session session;
            if (UnityEngine.Application.isEditor)
            {
                session = await DevLogin();
            }
            else
            {
                userId = await Quest.GetUser();
                var body = await Prove();
                body.proof = await Quest.GetProof();
                session = await Api.Post<Session>("/v1/login", body);
            }

            PlayerId = session.playfab.id;
            var player = PlayFabSettings.staticPlayer;
            player.PlayFabId = session.playfab.id;
            player.ClientSessionTicket = session.playfab.ticket;
            player.EntityId = session.playfab.entityId;
            player.EntityType = session.playfab.entityType;
            player.EntityToken = session.playfab.entityToken;
            Use(session);
        }

        static Task<Session> DevLogin()
        {
#if UNITY_EDITOR
            var name = "editor-" + SystemInfo.deviceUniqueIdentifier;
            if (name.Length > 32) name = name.Substring(0, 32);
            var key = UnityEditor.EditorPrefs.GetString("Deloadify.DevKey", "");
            return Api.Post<Session>("/v1/dev-login", new DevName { name = name }, null, key);
#else
            throw new InvalidOperationException();
#endif
        }

        static void Use(Session session)
        {
            token = session.token;
            nextBeat = session.beatEvery > 0
                ? DateTime.UtcNow.AddSeconds(session.beatEvery)
                : DateTime.MaxValue;
        }

        static async Task<Proof> Prove()
        {
            var challenge = await Api.Post<Challenge>("/v1/challenge", null);
            var scan = await Task.Run(Scanner.Scan);
            var report = JsonUtility.ToJson(scan);
            var attestation = await Quest.Attest(Bind(challenge.nonce, report));
            return new Proof
            {
                nonce = challenge.nonce,
                report = report,
                attestation = attestation,
                userId = userId,
            };
        }

        static string Bind(string nonce, string report)
        {
            using (var sha = SHA384.Create())
            {
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(nonce + "." + userId + "." + report));
                return Convert.ToBase64String(hash).Replace('+', '-').Replace('/', '_');
            }
        }

        static async Task<T> Call<T>(string path, object body)
        {
            if (!LoggedIn) await Login();
            try
            {
                return await Api.Post<T>(path, body, token);
            }
            catch (ApiException error) when (error.Status == 401)
            {
                await Login();
                return await Api.Post<T>(path, body, token);
            }
        }

        static async Task Beat()
        {
            beating = true;
            try
            {
                Use(await Api.Post<Session>("/v1/beat", await Prove(), token));
            }
            catch (ApiException error)
            {
                await Recover(error);
            }
            finally
            {
                beating = false;
            }
        }

        static async Task Recover(ApiException error)
        {
            nextBeat = DateTime.UtcNow.AddMinutes(1);
            if (error.Status == 401)
            {
                try
                {
                    await Login();
                    return;
                }
                catch (ApiException loginError)
                {
                    error = loginError;
                }
            }
            if (!error.Blocked) return;
            token = null;
            nextBeat = DateTime.MaxValue;
            PlayFabSettings.staticPlayer.ForgetAllCredentials();
            Kicked?.Invoke(error.Code);
        }

        async void Update()
        {
            if (beating || DateTime.UtcNow < nextBeat) return;
            try
            {
                await Beat();
            }
            catch (Exception error)
            {
                nextBeat = DateTime.UtcNow.AddMinutes(1);
                Debug.LogException(error);
            }
        }
    }
}
