#if PHOTON_UNITY_NETWORKING
using System.Threading.Tasks;
using Photon.Pun;
using Photon.Realtime;

namespace Deloadify
{
    public static class PhotonLogin
    {
        public static async Task<bool> Connect()
        {
            var values = new AuthenticationValues { AuthType = CustomAuthenticationType.Custom };
            values.AddAuthParameter("ticket", await Guard.GetTicket());
            PhotonNetwork.AuthValues = values;
            return PhotonNetwork.ConnectUsingSettings();
        }
    }
}
#endif
