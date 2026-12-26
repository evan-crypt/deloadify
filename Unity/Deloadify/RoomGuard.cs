#if PHOTON_UNITY_NETWORKING
using System;
using System.Collections;
using System.Linq;
using System.Threading.Tasks;
using Photon.Pun;
using Photon.Realtime;
using UnityEngine;
using UnityEngine.Events;
using UnityEngine.SceneManagement;

namespace Deloadify
{
    public class RoomGuard : MonoBehaviour
    {
        [Serializable]
        public class PlayerEvent : UnityEvent<Player>
        {
        }

        public float checkSeconds = 60;
        public bool moveRooms = true;
        public bool leaveUnsafe = true;
        public PlayerEvent onUntrusted = new PlayerEvent();
        public UnityEvent onUnsafeRoom = new UnityEvent();

        void OnEnable()
        {
            Guard.Kicked += Leave;
            StartCoroutine(Watch());
        }

        void OnDisable()
        {
            Guard.Kicked -= Leave;
        }

        void Leave(string reason)
        {
            PhotonNetwork.Disconnect();
            SceneManager.LoadScene(0);
        }

        IEnumerator Watch()
        {
            var next = 0f;
            var room = "";
            while (true)
            {
                yield return new WaitForSecondsRealtime(1);
                if (!PhotonNetwork.InRoom || RoomMove.Active) continue;
                var others = PhotonNetwork.PlayerListOthers;
                if (others.Length == 0) continue;
                if (PhotonNetwork.CurrentRoom.Name == room && Time.realtimeSinceStartup < next) continue;
                room = PhotonNetwork.CurrentRoom.Name;
                next = Time.realtimeSinceStartup + checkSeconds;
                if (others.Any(player => string.IsNullOrEmpty(player.UserId)))
                {
                    LeaveUnsafe();
                    continue;
                }

                var task = Check(room, others);
                yield return new WaitUntil(() => task.IsCompleted);
            }
        }

        void LeaveUnsafe()
        {
            Debug.LogError("Deloadify: room has no user IDs. Set PublishUserId = true in your RoomOptions.");
            onUnsafeRoom.Invoke();
            if (leaveUnsafe) PhotonNetwork.LeaveRoom(false);
        }

        async Task Check(string room, Player[] others)
        {
            try
            {
                var ids = others.Select(player => player.UserId).ToArray();
                var dead = await Guard.GetDead(ids);
                if (dead.Length == 0 || !IsIn(room)) return;
                foreach (var player in others.Where(player => dead.Contains(player.UserId))) Hide(player);
                if (!moveRooms) return;
                var next = await Guard.GetMove(room, ids);
                if (!string.IsNullOrEmpty(next) && IsIn(room)) RoomMove.Go(next);
            }
            catch (Exception error)
            {
                Debug.LogWarning("Deloadify: player check failed: " + error.Message);
            }
        }

        static bool IsIn(string room)
        {
            return PhotonNetwork.InRoom && PhotonNetwork.CurrentRoom.Name == room;
        }

        void Hide(Player player)
        {
            foreach (var view in PhotonNetwork.PhotonViewCollection)
            {
                if (view.CreatorActorNr == player.ActorNumber) view.gameObject.SetActive(false);
            }
            onUntrusted.Invoke(player);
        }
    }
}
#endif
