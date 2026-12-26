#if PHOTON_UNITY_NETWORKING
using System.Collections.Generic;
using ExitGames.Client.Photon;
using Photon.Pun;
using Photon.Realtime;
using UnityEngine;

namespace Deloadify
{
    public class RpcGuard : MonoBehaviour, IOnEventCallback
    {
        class Counter
        {
            public float start;
            public int count;
        }

        public int maxEvents = 200;

        static readonly Dictionary<string, Counter> counters = new Dictionary<string, Counter>();
        static readonly Dictionary<string, Tally> tallies = new Dictionary<string, Tally>();

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Clear()
        {
            counters.Clear();
            tallies.Clear();
        }

        public static bool Owns(PhotonMessageInfo info, PhotonView view)
        {
            if (info.Sender != null && view != null && view.OwnerActorNr == info.Sender.ActorNumber) return true;
            return Deny(info.Sender);
        }

        public static bool Near(PhotonMessageInfo info, Vector3 point, float metres)
        {
            if (info.Sender == null) return false;
            var player = MotionGuard.Find(info.Sender.ActorNumber);
            if (player == null)
            {
                Debug.LogWarning("Deloadify: RpcGuard.Near needs MotionGuard on the player prefab.");
                return false;
            }
            return Vector3.Distance(player.position, point) <= metres || Deny(info.Sender);
        }

        public static bool Rate(PhotonMessageInfo info, string name, int perSecond)
        {
            if (info.Sender == null) return false;
            return Count(info.Sender.ActorNumber, name, perSecond) || Deny(info.Sender);
        }

        static bool Count(int actor, string name, int perSecond)
        {
            var key = actor + "." + name;
            if (!counters.TryGetValue(key, out var counter)) counters[key] = counter = new Counter();
            if (Time.realtimeSinceStartup - counter.start >= 1)
            {
                counter.start = Time.realtimeSinceStartup;
                counter.count = 0;
            }
            counter.count++;
            return counter.count <= perSecond;
        }

        static bool Deny(Player sender)
        {
            Blame(sender, "rpc");
            return false;
        }

        static void Blame(Player sender, string kind)
        {
            if (sender == null || sender.IsLocal || string.IsNullOrEmpty(sender.UserId)) return;
            var key = sender.UserId + "." + kind;
            if (!tallies.TryGetValue(key, out var tally)) tallies[key] = tally = new Tally();
            if (tally.Hit(Time.realtimeSinceStartup, 5, 60, 1)) Guard.Report(sender.UserId, kind);
        }

        void OnEnable()
        {
            counters.Clear();
            tallies.Clear();
            PhotonNetwork.AddCallbackTarget(this);
        }

        void OnDisable()
        {
            PhotonNetwork.RemoveCallbackTarget(this);
        }

        public void OnEvent(EventData data)
        {
            if (data.Sender <= 0 || !PhotonNetwork.InRoom) return;
            if (Count(data.Sender, "events", maxEvents)) return;
            Blame(PhotonNetwork.CurrentRoom.GetPlayer(data.Sender), "flood");
        }
    }
}
#endif
