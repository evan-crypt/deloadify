#if PHOTON_UNITY_NETWORKING
using Photon.Pun;
using UnityEngine;

namespace Deloadify
{
    public class MotionGuard : MonoBehaviourPun
    {
        public Transform tracked;
        public float maxSpeed = 15;
        public int hitsToReport = 5;
        public float hitSeconds = 30;

        Vector3 last;
        float lastTime;
        float firstHit;
        int hits;

        void OnEnable()
        {
            if (tracked == null) tracked = transform;
            last = tracked.position;
            lastTime = Time.time;
            hits = 0;
        }

        void Update()
        {
            var elapsed = Time.time - lastTime;
            if (photonView.IsMine || elapsed < 1) return;

            var speed = Vector3.Distance(tracked.position, last) / elapsed;
            last = tracked.position;
            lastTime = Time.time;
            if (speed > maxSpeed) Hit();
        }

        void Hit()
        {
            if (hits == 0 || Time.time - firstHit > hitSeconds)
            {
                firstHit = Time.time;
                hits = 0;
            }
            hits++;
            if (hits < hitsToReport) return;
            hits = 0;
            var owner = photonView.Owner;
            if (owner != null && !string.IsNullOrEmpty(owner.UserId)) Guard.Report(owner.UserId, "speed");
        }
    }
}
#endif
