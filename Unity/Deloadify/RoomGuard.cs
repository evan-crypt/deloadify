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
        public PlayerEvent onUntrusted = new PlayerEvent();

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
            var wait = new WaitForSecondsRealtime(checkSeconds);
            while (true)
            {
                yield return wait;
                if (!PhotonNetwork.InRoom) continue;
                var others = PhotonNetwork.PlayerListOthers;
                if (others.Length == 0) continue;

                var task = GetDead(others);
                yield return new WaitUntil(() => task.IsCompleted);
                foreach (var player in task.Result) Hide(player);
            }
        }

        static async Task<Player[]> GetDead(Player[] others)
        {
            var hidden = others.Where(player => string.IsNullOrEmpty(player.UserId)).ToArray();
            if (hidden.Length > 0)
            {
                Debug.LogError("Deloadify: set PublishUserId = true in your RoomOptions.");
                return new Player[0];
            }
            try
            {
                var dead = await Guard.GetDead(others.Select(player => player.UserId).ToArray());
                return others.Where(player => dead.Contains(player.UserId)).ToArray();
            }
            catch (Exception error)
            {
                Debug.LogWarning("Deloadify: player check failed: " + error.Message);
                return new Player[0];
            }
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
