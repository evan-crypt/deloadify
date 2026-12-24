using System.Threading.Tasks;
using Oculus.Platform;

namespace Deloadify
{
    static class Quest
    {
        static bool ready;

        public static async Task<string> GetUser()
        {
            if (!ready)
            {
                await Run(Core.AsyncInitialize());
                ready = true;
            }
            await Run(Entitlements.IsUserEntitledToApplication());
            var user = await Run(Users.GetLoggedInUser());
            return user.ID.ToString();
        }

        public static async Task<string> GetProof()
        {
            return (await Run(Users.GetUserProof())).Value;
        }

        public static Task<string> Attest(string nonce)
        {
            return Run(DeviceApplicationIntegrity.GetIntegrityToken(nonce));
        }

        static Task<T> Run<T>(Request<T> request)
        {
            var done = new TaskCompletionSource<T>();
            request.OnComplete(message =>
            {
                if (message.IsError) done.TrySetException(Fail(message));
                else done.TrySetResult(message.Data);
            });
            return done.Task;
        }

        static Task Run(Request request)
        {
            var done = new TaskCompletionSource<bool>();
            request.OnComplete(message =>
            {
                if (message.IsError) done.TrySetException(Fail(message));
                else done.TrySetResult(true);
            });
            return done.Task;
        }

        static ApiException Fail(Message message)
        {
            UnityEngine.Debug.LogWarning("Deloadify: " + message.GetError().Message);
            return new ApiException(0, "platform");
        }
    }
}
