# Deloadify

Anti-cheat for Unity games on Meta Quest. It checks the headset while your loading screen is up, and a server you run on Railway decides who gets into PlayFab and Photon.

- [How it works](#how-it-works)
- [What it can and can't stop](#what-it-can-and-cant-stop)
- [Setup](#setup)
- [Using it in your game](#using-it-in-your-game)
- [Banning players](#banning-players)
- [Before you release](#before-you-release)
- [Fixing problems](#fixing-problems)
- [Reference](#reference)

## How it works

1. The loading screen asks your server for a random code that works once.
2. The game scans for root, `su`, Magisk, Frida, injected libraries and debuggers, and writes a report.
3. Meta's attestation service signs a statement about the headset and the installed game. The random code, the player's ID and the report are hashed into that statement, so none of them can be swapped afterwards.
4. Your server sends the signed statement to Meta to be verified, then checks the report.
5. If everything passes, the server logs the player into PlayFab and returns a 15-minute JWT.
6. To join Photon, the game trades the JWT for a ticket that lasts 60 seconds and works once. Photon asks your server whether the ticket is real.
7. Every 10 minutes the whole check runs again. If it fails, the session ends.

A modded game can skip the loading screen, but it still has no PlayFab login and no Photon ticket.

| Check | Where it is decided |
| --- | --- |
| Rooted headset or unlocked bootloader | Meta, verified by your server |
| Modified or re-signed APK | Meta, verified by your server |
| Sideloaded copy | Meta, verified by your server |
| Meta account is real | Meta, verified by your server |
| Reused or edited check results | Your server |
| `su`, Magisk, KernelSU and APatch files or mounts | Scanned in the game, judged by your server |
| Frida, Xposed, Zygisk and common Quest mod loaders | Scanned in the game, judged by your server |
| Libraries loaded from writable folders | Scanned in the game, judged by your server |
| Attached debugger | Scanned in the game, judged by your server |

## What it can and can't stop

The checks decided by Meta are the strong ones, because the answer doesn't come from your game. The in-game scan catches ordinary tools, but someone skilled enough to control the game's memory can make it report nothing.

No anti-cheat makes a game impossible to mod. These gaps remain:

- A new exploit that Meta can't detect yet can pass attestation.
- Deloadify can't tell if a player moves too fast or hits from too far away. Check important actions in your own game logic.
- Photon keeps a player connected until they leave. `RoomGuard` hides players whose checks stopped, but it can't force a modified game to disconnect.
- IL2CPP metadata is not encrypted. That needs a modified Unity runtime for each Unity version, and it only slows down people reading your code.

Never trust the game with money, items or bans. Keep those on the server.

## Setup

Plan on doing these in order. Dashboards get redesigned now and then, so a button may have moved slightly.

You need:

- Unity 2021.3 or newer with Android Build Support
- A Quest 2, Quest Pro, Quest 3 or Quest 3S
- [Node.js](https://nodejs.org) 22.9 or newer
- Accounts for [Meta Horizon developers](https://developers.meta.com/horizon/), [PlayFab](https://playfab.com), [Photon](https://dashboard.photonengine.com) and [Railway](https://railway.com)
- This repository in your own GitHub account, and a copy on your computer

### 1. Create the Meta app

1. Open the [Meta Horizon Developer Dashboard](https://developers.meta.com/horizon/manage/) and click **Create a New App**. Skip this if your game already has one.
2. Choose **Meta Horizon Store** as the platform and click **Create**.
3. In the left menu open **Development > API**.
4. Copy the **App ID** and the **App Secret** into a private note. The secret must never go into Unity.
5. Open **Data Use Checkup** for the app. Add **User ID** and **User Profile**, choose the use "Identify users across sessions", and submit the request.

Players' IDs come back as `0` until Meta approves User ID, and login will fail until then.

### 2. Prepare the Unity project

1. Install the **Meta XR Platform SDK** (or the All-in-One SDK), version 55 or newer.
2. Open **Window > Meta > Platform > Editing Settings** and paste your App ID.
3. Install the PlayFab SDK. Import the [PlayFab Editor Extensions](https://aka.ms/PlayFabUnityEdEx), then click **Install PlayFab SDK** in its panel.
4. Install **PUN 2** from the Asset Store. For Fusion, see [Photon Fusion](#photon-fusion).
5. Open **Window > TextMeshPro > Import TMP Essential Resources**.
6. Drag the `Unity/Deloadify` folder from this repository into your project's `Assets` folder.

You should now see a **Deloadify** menu at the top of Unity. If it is missing, look for red errors in the Console. They usually mean one of the SDKs above isn't installed.

### 3. Create a keystore and get its fingerprint

The keystore signs your game. The fingerprint is how the server recognises your real build.

1. Open **Edit > Project Settings > Player > Android > Publishing Settings**.
2. Click **Keystore Manager**, then **Keystore > Create New**. Save the file outside the project, set passwords and add a key. If the game is already published, use its existing keystore.
3. Back up the keystore and passwords. You can't update a published game without them.
4. Get the fingerprint, using your own file name and alias:

```bash
keytool -list -v -keystore my-game.keystore -alias my-alias
```

5. Copy the value next to **SHA256**. It looks like `AB:12:CD:...`.

If `keytool` isn't found, use the copy that comes with Unity, inside the Editor folder at `PlaybackEngines/AndroidPlayer/OpenJDK/bin`.

Also note your package name from **Player > Android > Other Settings > Identification**, for example `com.studio.game`.

### 4. Get your PlayFab details

1. Open PlayFab Game Manager and create a title, or open an existing one.
2. Copy the **Title ID**. It is a short code such as `1A2B3`.
3. Click the gear icon, then **Title settings > Secret Keys**. Copy a secret key into your private note.
4. In Unity, open the PlayFab Editor Extensions settings and enter the Title ID. Leave the developer secret key empty.

### 5. Generate the server settings

Open a terminal in the `server` folder and run:

```bash
npm run setup
```

It asks for the values you collected and creates random keys for the rest. At the end it prints a block of settings. Keep the terminal open, because Railway needs that block next.

The same settings are saved in `server/.env`, which Git ignores. Don't share it or commit it.

### 6. Put the server on Railway

1. In Railway click **New Project** and choose to deploy from a GitHub repo. Give Railway access to this repository and select it.
2. Railway finds the `Dockerfile` by itself. Leave the root directory empty. The first deploy fails because the settings aren't there yet, which is expected.
3. Open the service, go to **Variables**, open the **Raw Editor** and paste the block from step 5. Save and deploy the change.
4. Go to **Settings > Networking > Public Networking** and click **Generate Domain**. If it asks for a port, use the number shown in the deploy log after `listening on port`.
5. In **Settings**, set the healthcheck path to `/health`.
6. Keep the service at **one replica** and leave **Serverless** off. Logins are kept in memory, so a second copy wouldn't know about them.

Open `https://YOUR-DOMAIN/health` in a browser. It should show:

```json
{"ok":true}
```

Last, add your address to `server/.env` for the ban command:

```
SERVER_URL=https://YOUR-DOMAIN
```

A redeploy or restart clears active sessions. Games log in again by themselves.

### 7. Lock PlayFab

This stops people from logging in to PlayFab directly and skipping your server.

**Existing games:** this blocks every other client login, including the one in versions players already have. Deloadify also creates a new PlayFab account for each Meta user, so old progress won't appear by itself. Plan the move first, or test on a separate title.

From the `server` folder run:

```bash
npm run lockdown
```

You should see `Done. 24 client APIs are blocked`. The command also blocks the game from changing currency or statistics itself. Your existing PlayFab rules stay, and it is safe to run again.

### 8. Connect Photon

1. Open the [Photon Dashboard](https://dashboard.photonengine.com), create a PUN app or open yours, and copy its App ID.
2. In Unity open **Window > Photon Unity Networking** and use the wizard to enter the App ID.
3. Back in the dashboard, open the app's details and find the **Authentication** section.
4. Add a **Custom Server** provider with these values:

| Field | Value |
| --- | --- |
| Authentication URL | `https://YOUR-DOMAIN/v1/photon` |
| Key | `key` |
| Value | your `PHOTON_KEY` from `server/.env` |

5. Turn **on** the option that rejects clients when the authentication service isn't available.
6. Turn **off** the option that allows anonymous clients. It appears after you add the provider.
7. Save.

Step 6 matters most. With anonymous clients allowed, anyone can join without a check.

### 9. Add the loading screen

1. Create a scene called `Loading`. Add your normal XR camera rig and anything you want players to see.
2. Open **Deloadify > Setup**.
3. Set **Server URL** to `https://YOUR-DOMAIN`.
4. Set **DEV_KEY** to the value from `server/.env`. It is saved only on your computer and lets you press Play in the Editor.
5. Type the name of your first game scene, then click **Add loading screen to open scene**.
6. Move the text where you want it, then save the scene.
7. Click **Apply release settings**, and fix any warning shown in the window.
8. Open **File > Build Settings**. Put `Loading` first at index 0, and add your other scenes below it.

Press Play in the `Loading` scene. The text should change and your game scene should open. The Editor uses a test login, so this proves the connection works but doesn't test attestation.

### 10. Connect to Photon through Deloadify

Find where your game calls `PhotonNetwork.ConnectUsingSettings()` and replace it:

```csharp
using Deloadify;
using Photon.Pun;
using UnityEngine;

public class Launcher : MonoBehaviourPunCallbacks
{
    async void Start()
    {
        await PhotonLogin.Connect();
    }
}
```

Remove any code that sets `PhotonNetwork.AuthValues`. Also remove your old PlayFab login, since the player is already logged in.

Wherever you create a room, publish user IDs:

```csharp
var options = new RoomOptions { MaxPlayers = 10, PublishUserId = true };
PhotonNetwork.CreateRoom(roomName, options);
```

Then add the **RoomGuard** component to an object in every multiplayer scene. It sends rejected players back to the loading screen and hides others whose checks stopped.

### 11. Test on a headset

1. Build a normal APK, with **Development Build** off.
2. Install it on your Quest. `ALLOW_SIDELOAD` is `true` for now, so a copy you install yourself is accepted if it has the right signature.
3. Start the game while watching the Railway deploy logs.

If the game opens, attestation, PlayFab and the scan all work. If not, the log has a line with the exact reason. Look it up in [Fixing problems](#fixing-problems).

Test on every headset model you support before you go further.

## Using it in your game

| Code | What it does |
| --- | --- |
| `await Guard.Login()` | Runs the full check. The loading screen does this for you. |
| `Guard.PlayerId` | The player's PlayFab ID, also used as their Photon user ID |
| `await PhotonLogin.Connect()` | Gets a new ticket and connects PUN |
| `await Guard.Claim("daily")` | Asks the server for a reward |
| `Guard.Kicked += reason => { }` | Runs when a check fails during play. `RoomGuard` already handles this. |

PlayFab calls such as `PlayFabClientAPI.GetUserInventory` work as normal after the loading screen.

If a request fails, these methods throw an `ApiException`. Its `Code` says why.

### Server rewards

The game only sends a reward's name. The amount and the waiting time come from `server/rewards.json`:

```json
{
  "daily": { "currency": "CO", "amount": 100, "hours": 24 }
}
```

Create the matching two-letter currency in PlayFab first. This uses PlayFab's original virtual currency, so it won't work with titles that only use Economy V2.

```csharp
try
{
    var reward = await Guard.Claim("daily");
    Debug.Log($"You now have {reward.balance} coins");
}
catch (ApiException error) when (error.Code == "not_ready")
{
    Debug.Log("Come back tomorrow");
}
```

### Photon Fusion

Skip `PhotonLogin` and `RoomGuard`, and pass the ticket when you start the game:

```csharp
var values = new Fusion.Photon.Realtime.AuthenticationValues
{
    AuthType = Fusion.Photon.Realtime.CustomAuthenticationType.Custom
};
values.AddAuthParameter("ticket", await Guard.GetTicket());

await runner.StartGame(new StartGameArgs
{
    GameMode = GameMode.Shared,
    SessionName = roomName,
    AuthValues = values
});
```

Listen to `Guard.Kicked` and shut down the runner there. Add the provider from step 8 to your Fusion app in the dashboard.

## Banning players

Run these from the `server` folder. The player ID is the PlayFab ID.

Ban for 24 hours:

```bash
npm run ban -- PLAYER_ID --reason "Speed hacks" --hours 24
```

Ban forever, including the headset:

```bash
npm run ban -- PLAYER_ID --reason "Speed hacks" --device
```

Undo a ban:

```bash
npm run ban -- PLAYER_ID --undo --ban-id BAN_ID
```

Headset bans need Meta's approval first. Request **Device Ban** in Data Use Checkup. The command prints a `banId`. Save it, because you need it to undo a headset ban. Leave out `--ban-id` for account-only bans.

Failed checks never ban anyone automatically. The player is only refused, so a false alarm can't cost someone their account.

## Before you release

1. Open **Distribution > Release Channels** in the Meta dashboard. Upload the build to a test channel, such as ALPHA, with Meta Quest Developer Hub, and invite yourself.
2. In Railway, set `ALLOW_SIDELOAD` to `false`.
3. Delete `DEV_KEY` from Railway. Editor login stops working, which is the point.
4. Uninstall your sideloaded copy, install the game from the channel and check that it opens.
5. Install the APK by hand and check that it is now refused.
6. Check in Photon that anonymous clients are off and unavailable authentication rejects players.
7. Make sure no secret is in your Unity project. The game needs only the server URL and the public app IDs.

To keep developing after release, run a second Railway service with its own PlayFab title and Photon app, and leave `DEV_KEY` on only there.

## Fixing problems

Players see a short message. The real reason is in the Railway logs, on a line with `"event":"refused"`.

| Log or message | Fix |
| --- | --- |
| `Fix these variables` | A Railway variable is missing or wrong. The log lists each one. |
| `Meta refused META_APP_ID / META_APP_SECRET` | Copy both again from **Development > API**. |
| `userId is not a Meta user ID` | User ID isn't approved in Data Use Checkup, or you aren't signed in with an account that can use the app. |
| `Meta user proof is invalid` | The App ID in Unity and on the server belong to different apps. |
| `signed with ...` | The APK used another keystore. If that build is yours, put the fingerprint from the log in `CERT_SHA256`. |
| `package is ...` | `PACKAGE_ID` doesn't match your Unity package name. |
| `app integrity is NotRecognized` | The copy is sideloaded and `ALLOW_SIDELOAD` is off. Install from a release channel. |
| `device integrity is Basic` or `NotTrusted` | Meta considers the headset rooted or unlocked. |
| `root: ...`, `hooks: ...` or `libs: ...` | The scan found the item listed. See below if it is a false alarm. |
| `device scan did not finish` | The headset blocked part of the scan. Note the model and OS version, and test `Scanner.cs` there. |
| `PlayFab ... NotAuthorized` | `PLAYFAB_SECRET` or `PLAYFAB_TITLE_ID` is wrong. |
| `key does not match PHOTON_KEY` | Fix the `key` value in the Photon dashboard. |
| Photon says `Login required` | The ticket was already used or is over 60 seconds old. Call `PhotonLogin.Connect()` for every new connection. |
| `Editor login refused` | `DEV_KEY` in **Deloadify > Setup** doesn't match Railway. |
| `Could not verify your Meta account` | Check the App ID in Unity, and that the account owns the app or is invited to its channel. |
| `set PublishUserId = true` | Add it to the `RoomOptions` where the room is created. |
| `reward_unpaid` | PlayFab didn't confirm the payment. Check the player's balance before paying by hand. |
| Everyone gets `busy` | More than 60 requests a minute came from one address. |

For a false alarm, remove the matching name from the lists at the top of `Scanner.cs` and publish an update.

Meta allows 100 attestations an hour and 200 a day per headset. Normal play uses about six an hour, but restarting the game constantly while testing can reach the limit.

## Reference

### Server variables

| Name | Needed | Meaning |
| --- | --- | --- |
| `META_APP_ID`, `META_APP_SECRET` | Yes | From the Meta dashboard |
| `PACKAGE_ID` | Yes | Android package name |
| `CERT_SHA256` | Yes | Keystore fingerprint. Separate several with commas. |
| `PLAYFAB_TITLE_ID`, `PLAYFAB_SECRET` | Yes | From PlayFab Game Manager |
| `JWT_SECRET` | Yes | Signs player tokens. Changing it logs everyone out. |
| `PHOTON_KEY` | Yes | Proves a request came from your Photon app |
| `ADMIN_KEY` | Yes | Allows ban commands |
| `DEV_KEY` | No | Allows Editor login. Remove it on the live server. |
| `ALLOW_SIDELOAD` | No | `true` accepts builds you install by hand |
| `MIN_VERSION` | No | Refuses older game versions, for example `1.4.0` |

### Project layout

```
Dockerfile          Railway build
server/src          Login, attestation, JWT, Photon and PlayFab
server/scripts      Setup, PlayFab lockdown and bans
server/test         Server tests
Unity/Deloadify     Drag this into Assets
```

Run the server tests from the `server` folder:

```bash
npm test
```
