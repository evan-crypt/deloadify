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
            public string drill;
            public string rules;
            public int[] seeds;
        }

        [Serializable]
        class Accusation
        {
            public string playerId;
            public string kind;
            public float[] points;
        }

        [Serializable]
        class Proof
        {
            public string nonce;
            public string report;
            public string attestation;
            public string key;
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
            public string vault;
        }

        [Serializable]
        class DevName
        {
            public string name;
            public string version;
        }

        [Serializable]
        class Ticket
        {
            public string ticket;
        }

        [Serializable]
        class Pong
        {
            public bool recheck;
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
        class Move
        {
            public string room;
            public string[] ids;
        }

        [Serializable]
        class DeadPlayers
        {
            public string[] dead;
            public bool recheck;
        }

        public static event Action<string> Kicked;

        public static string PlayerId { get; private set; }
        public static bool LoggedIn => token != null;

        static Guard instance;
        static Task login;
        static string token;
        static string userId;
        static DateTime nextBeat;
        static DateTime nextScan;
        static bool beating;
        static bool flagged;
        static string rules = "";

        internal static string VaultKey { get; private set; }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Clear()
        {
            Kicked = null;
            PlayerId = null;
            instance = null;
            login = null;
            token = null;
            userId = null;
            VaultKey = null;
            beating = false;
            flagged = false;
            rules = "";
            nextBeat = DateTime.MaxValue;
            nextScan = DateTime.MaxValue;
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
            var reply = await Call<DeadPlayers>("/v1/players", new Players { ids = ids });
            if (reply.recheck && nextBeat != DateTime.MaxValue) nextBeat = DateTime.UtcNow;
            return reply.dead;
        }

        public static async Task<string> GetMove(string room, string[] ids)
        {
            return (await Call<Move>("/v1/move", new Move { room = room, ids = ids })).room;
        }

        public static async void Report(string playerId, string kind, float[] points = null)
        {
            try
            {
                var body = new Accusation { playerId = playerId, kind = kind, points = points };
                await Call<Accusation>("/v1/report", body);
            }
            catch (Exception error)
            {
                Debug.LogWarning("Deloadify: report failed: " + error.Message);
            }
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
            VaultKey = session.vault;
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
            return Api.Post<Session>("/v1/dev-login", new DevName { name = name, version = UnityEngine.Application.version }, null, key);
#else
            throw new InvalidOperationException();
#endif
        }

        static void Use(Session session)
        {
            token = session.token;
            nextBeat = DateTime.MaxValue;
            nextScan = DateTime.MaxValue;
            if (session.beatEvery <= 0) return;
            nextBeat = DateTime.UtcNow.AddSeconds(session.beatEvery);
            PlanScan();
        }

        static void PlanScan()
        {
            nextScan = DateTime.UtcNow.AddSeconds(UnityEngine.Random.Range(30f, 90f));
        }

        static async Task LightScan()
        {
            nextScan = DateTime.MaxValue;
            var report = await Task.Run(() => Scanner.Scan("", rules, false));
            if (!LoggedIn || nextBeat == DateTime.MaxValue) return;
            var clean = report.IsClean && report.rules.Count == 0;
            PlanScan();
            if (!clean && !flagged) nextBeat = DateTime.UtcNow;
            flagged = !clean;
            await Ping();
        }

        static async Task Ping()
        {
            try
            {
                var pong = await Api.Post<Pong>("/v1/ping", null, token);
                if (pong.recheck && nextBeat != DateTime.MaxValue) nextBeat = DateTime.UtcNow;
            }
            catch (ApiException error) when (error.Status == 401 || error.Blocked)
            {
                await Recover(error);
            }
            catch (ApiException error)
            {
                Debug.LogWarning("Deloadify: ping failed: " + error.Code);
            }
        }

        static async Task<Proof> Prove()
        {
            var challenge = await Api.Post<Challenge>("/v1/challenge", null);
            rules = challenge.rules ?? "";
            var folder = GameFiles.Folder;
            var scan = await Task.Run(() =>
            {
                var result = Scanner.Scan(challenge.drill, rules, true);
                result.files = GameFiles.Check(folder, challenge.seeds);
                return result;
            });
            var report = JsonUtility.ToJson(scan);
            var key = await HeadsetKey.Get();
            var attestation = await Quest.Attest(Bind(challenge.nonce, report, key));
            return new Proof
            {
                nonce = challenge.nonce,
                report = report,
                attestation = attestation,
                key = key,
                userId = userId,
            };
        }

        static string Bind(string nonce, string report, string key)
        {
            using (var sha = SHA384.Create())
            {
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(string.Join(".", nonce, userId, report, key)));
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
            VaultKey = null;
            nextBeat = DateTime.MaxValue;
            nextScan = DateTime.MaxValue;
            PlayFabSettings.staticPlayer.ForgetAllCredentials();
            Kicked?.Invoke(error.Code);
        }

        async void Update()
        {
            if (beating) return;
            try
            {
                if (DateTime.UtcNow >= nextBeat) await Beat();
                else if (DateTime.UtcNow >= nextScan) await LightScan();
            }
            catch (Exception error)
            {
                nextBeat = DateTime.UtcNow.AddMinutes(1);
                Debug.LogException(error);
            }
        }
    }
}
