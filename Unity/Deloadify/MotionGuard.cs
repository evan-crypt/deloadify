#if PHOTON_UNITY_NETWORKING
using System.Collections.Generic;
using Photon.Pun;
using UnityEngine;

namespace Deloadify
{
    public class MotionGuard : MonoBehaviourPun
    {
        const float Step = 0.1f;
        const int ClipSize = 60;

        [Header("Speed")]
        public Transform tracked;
        public float maxSpeed = 15;
        public int hitsToReport = 5;
        public float hitSeconds = 30;

        [Header("Teleport")]
        public float maxJump = 8;
        public int jumpsToReport = 3;
        public float jumpSeconds = 120;
        public Transform[] respawns = new Transform[0];
        public float respawnRadius = 3;

        [Header("Long arms (0 is off)")]
        public Transform head;
        public Transform leftHand;
        public Transform rightHand;
        public float maxReach = 0;

        [Header("Fly and noclip (needs layers)")]
        public LayerMask ground = 0;
        public float maxHeight = 6;
        public float maxAirSeconds = 6;
        public LayerMask walls = 0;

        static readonly Dictionary<int, MotionGuard> players = new Dictionary<int, MotionGuard>();

        readonly List<Vector4> path = new List<Vector4>();
        readonly Tally speeding = new Tally();
        readonly Tally jumping = new Tally();
        readonly Tally reaching = new Tally();
        readonly Tally flying = new Tally();
        readonly Tally clipping = new Tally();

        int actor;
        Vector3 last;
        float lastTime;
        Vector3 secondStart;
        float secondTime;
        float airTime;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Clear()
        {
            players.Clear();
        }

        internal static Transform Find(int actor)
        {
            return players.TryGetValue(actor, out var guard) && guard != null ? guard.tracked : null;
        }

        void OnEnable()
        {
            if (tracked == null) tracked = transform;
            actor = photonView.OwnerActorNr;
            players[actor] = this;
            path.Clear();
            Restart();
        }

        void OnDisable()
        {
            if (players.TryGetValue(actor, out var guard) && guard == this) players.Remove(actor);
        }

        void Restart()
        {
            last = secondStart = tracked.position;
            lastTime = secondTime = Time.time;
            airTime = 0;
        }

        void Update()
        {
            var elapsed = Time.time - lastTime;
            if (photonView.IsMine || elapsed < Step) return;

            var now = tracked.position;
            if (path.Count == ClipSize) path.RemoveAt(0);
            path.Add(new Vector4(now.x, now.y, now.z, Time.time));
            if (Vector3.Distance(now, last) > maxJump + maxSpeed * elapsed)
            {
                if (!IsRespawn(now) && jumping.Hit(Time.time, jumpsToReport, jumpSeconds, 0.5f)) Report("teleport");
                Restart();
                return;
            }

            CheckWalls(now);
            CheckAir(now, elapsed);
            CheckReach();
            CheckSpeed(now);
            last = now;
            lastTime = Time.time;
        }

        bool IsRespawn(Vector3 point)
        {
            foreach (var respawn in respawns)
            {
                if (respawn != null && Vector3.Distance(respawn.position, point) <= respawnRadius) return true;
            }
            return false;
        }

        void CheckSpeed(Vector3 now)
        {
            var elapsed = Time.time - secondTime;
            if (elapsed < 1) return;
            var speed = Vector3.Distance(now, secondStart) / elapsed;
            secondStart = now;
            secondTime = Time.time;
            if (speed > maxSpeed && speeding.Hit(Time.time, hitsToReport, hitSeconds, 0)) Report("speed");
        }

        void CheckReach()
        {
            if (maxReach <= 0 || head == null) return;
            if (!IsLong(leftHand) && !IsLong(rightHand)) return;
            if (reaching.Hit(Time.time, 5, 30, 1)) Report("arms");
        }

        bool IsLong(Transform hand)
        {
            return hand != null && Vector3.Distance(head.position, hand.position) > maxReach;
        }

        void CheckAir(Vector3 now, float elapsed)
        {
            if (ground.value == 0) return;
            var falling = (now.y - last.y) / elapsed < -1;
            if (falling || Physics.Raycast(now, Vector3.down, maxHeight, ground, QueryTriggerInteraction.Ignore))
            {
                airTime = 0;
                return;
            }
            airTime += elapsed;
            if (airTime < maxAirSeconds) return;
            airTime = 0;
            if (flying.Hit(Time.time, 2, 120, 0)) Report("fly");
        }

        void CheckWalls(Vector3 now)
        {
            if (walls.value == 0) return;
            if (!Physics.Linecast(last, now, walls, QueryTriggerInteraction.Ignore)) return;
            if (clipping.Hit(Time.time, 4, 60, 1)) Report("noclip");
        }

        void Report(string kind)
        {
            var owner = photonView.Owner;
            if (owner != null && !string.IsNullOrEmpty(owner.UserId)) Guard.Report(owner.UserId, kind, GetClip());
        }

        float[] GetClip()
        {
            var points = new float[path.Count * 4];
            for (var i = 0; i < path.Count; i++)
            {
                points[i * 4] = Round(path[i].x);
                points[i * 4 + 1] = Round(path[i].y);
                points[i * 4 + 2] = Round(path[i].z);
                points[i * 4 + 3] = Round(path[i].w - path[0].w);
            }
            return points;
        }

        static float Round(float value)
        {
            return Mathf.Round(value * 100) / 100;
        }
    }
}
#endif
