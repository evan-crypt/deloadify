#if PHOTON_UNITY_NETWORKING
using System;
using System.Collections;
using Photon.Pun;
using Photon.Realtime;
using UnityEngine;

namespace Deloadify
{
    public class RoomMove : MonoBehaviour
    {
        public static bool Active { get; private set; }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Clear()
        {
            Active = false;
        }

        internal static void Go(string room)
        {
            if (Active) return;
            Active = true;
            var mover = new GameObject("Deloadify Move").AddComponent<RoomMove>();
            DontDestroyOnLoad(mover.gameObject);
            mover.StartCoroutine(mover.Run(room, Copy(PhotonNetwork.CurrentRoom)));
        }

        static RoomOptions Copy(Room room)
        {
            return new RoomOptions
            {
                MaxPlayers = (byte)room.MaxPlayers,
                IsVisible = false,
                PublishUserId = true,
                PlayerTtl = room.PlayerTtl,
                EmptyRoomTtl = room.EmptyRoomTtl,
                CustomRoomProperties = room.CustomProperties,
            };
        }

        IEnumerator Run(string room, RoomOptions options)
        {
            PhotonNetwork.LeaveRoom(false);
            for (var tries = 0; tries < 3 && !IsIn(room); tries++)
            {
                yield return Wait(CanJoin);
                if (CanJoin()) PhotonNetwork.JoinOrCreateRoom(room, options, TypedLobby.Default);
                yield return Wait(() => IsIn(room));
            }
            if (!IsIn(room)) Debug.LogWarning("Deloadify: could not move to the new room.");
            Destroy(gameObject);
        }

        static bool CanJoin()
        {
            return PhotonNetwork.IsConnectedAndReady && !PhotonNetwork.InRoom
                && PhotonNetwork.Server == ServerConnection.MasterServer;
        }

        static bool IsIn(string room)
        {
            return PhotonNetwork.InRoom && PhotonNetwork.CurrentRoom.Name == room;
        }

        static IEnumerator Wait(Func<bool> done)
        {
            var end = Time.realtimeSinceStartup + 10;
            while (!done() && Time.realtimeSinceStartup < end) yield return null;
        }

        void OnDestroy()
        {
            Active = false;
        }
    }
}
#endif
