# Deloadify

Anti-cheat for Unity games on Meta Quest. It checks the headset while your loading screen is up, and a server you run on Railway decides who gets into PlayFab and Photon.

- [How it works](#how-it-works)
- [What it can and can't stop](#what-it-can-and-cant-stop)
- [Setup](#setup)
- [Using it in your game](#using-it-in-your-game)
- [Banning players](#banning-players)
- [The dashboard](#the-dashboard)
- [Before you release](#before-you-release)
- [Fixing problems](#fixing-problems)
- [Reference](#reference)

## How it works

1. The loading screen asks your server for a random code that works once, plus the name of a decoy.
2. The game plants the decoy in its own memory and threads, then scans for root, `su`, Magisk, Frida, injected code, changed game code and debuggers. A scan that doesn't find the decoy counts as failed, so returning a fixed "all clear" doesn't work.
3. Meta's attestation service signs a statement about the headset and the installed game. The random code, the player's ID and the scan report are hashed into that statement, so none of them can be swapped afterwards.
4. Your server sends the signed statement to Meta to be verified, then judges the report.
5. If everything passes, the server logs the player into PlayFab and returns a 15-minute JWT. The JWT is tied to a key in the headset's Android Keystore, and every request must be signed with it, so a stolen JWT is useless on another device.
6. To join Photon, the game trades the JWT for a ticket that lasts 60 seconds and works once. Photon asks your server whether the ticket is real.
7. The whole check runs again at a random time every 6 to 12 minutes. A quick scan and a signed ping run every 30 to 90 seconds in between. A player whose pings stop counts as gone after 4 minutes: they can't join Photon rooms, and honest players hide them and move away.

The scanner is written in C and asks the Linux kernel directly, because the usual system functions are the first thing Frida scripts replace. It also compares the game's running code with the installed file byte by byte.

A modded game can skip the loading screen, but it still has no PlayFab login and no Photon ticket.

| Check | Where it is decided |
| --- | --- |
| Rooted headset or unlocked bootloader | Meta, verified by your server |
| Modified or re-signed APK | Meta, verified by your server |
| Sideloaded copy | Meta, verified by your server |
| Meta account is real | Meta, verified by your server |
| Reused or edited check results | Your server |
| Fifth failed scan within an hour | Your server locks that headset for an hour |
| Sixth account on one headset in a day | Your server refuses it |
| New account on a banned headset | Your server refuses it |
| `su`, Magisk, KernelSU and APatch files or mounts | Scanned in the game, judged by your server |
| Frida, Xposed, Zygisk and common Quest mod loaders | Scanned in the game, judged by your server |
| Game code changed in memory | Scanned in the game, judged by your server |
| Injected code or libraries loaded from writable folders | Scanned in the game, judged by your server |
| New cheats you add as live rules, without a game update | Scanned in the game, judged by your server |
| Changed, missing or extra OBB files | Random parts are hashed in the game and compared on your server |
| Attached debugger | Scanned in the game, judged by your server |
| Speed, teleport, long arms, fly and noclip | Watched by other players' games, counted by your server |
| RPCs from the wrong player, too far away or too often | Refused by other players' games through `RpcGuard` |
| Joining a room after checks stopped | Refused by your server through a Photon webhook |
| Copied JWT or replayed request | Your server |

### What happens if someone turns it off

| They try to | Result |
| --- | --- |
| Remove Deloadify from the game | The APK is modified, so Meta's check fails. No session, no PlayFab login and no Photon ticket. |
| Block or remove PlayFab in the game | Nothing changes. Your server logs in to PlayFab and checks bans itself, and it refuses everyone if that login fails. |
| Stop Deloadify after joining | Pings stop, and the player counts as gone after 4 minutes. |
| Delete their PlayFab account | Your server's own ban list also covers their Meta account. |
| Make a new account | Refused on the banned headset. |
| Play offline with a patched copy | They can, except for content you [locked](#lock-game-content). |

This depends on the Photon settings in step 8. With anonymous clients on, people can skip all of it. The dashboard lists unsafe settings under **Not safe yet**.

## What it can and can't stop

The checks decided by Meta are the strong ones, because the answer doesn't come from your game. The in-game scan is built to make a bypass slow and annoying, but it runs on a headset the player owns. Someone skilled with enough time can still study it and forge a clean report.

No anti-cheat makes a game impossible to mod. These gaps remain:

- A new exploit that Meta can't detect yet can pass attestation.
- `MotionGuard` and `RpcGuard` catch obvious cheats. They don't know your rules for hits, tags or scores, so your own code still has to check those.
- A cheater who controls the genuine game while it runs can still use its signing key on that same headset.
- Someone can point a copy of your game at their own Photon app and play there with other cheaters. They can't reach your real players.
- Someone who keeps an untouched copy of an OBB file can hash that copy instead. The file check catches simple edits, not experts.
- Changes to game data, such as an edited health value, are not detected. Only changed code is.
- Photon keeps a player connected until they leave. `RoomGuard` hides players whose checks stopped and moves everyone else to a new private room, but it can't force a modified game to disconnect.
- A PlayFab login lasts up to 24 hours, even after a kick. The lockdown leaves it almost nothing but reads. It doesn't cover PlayFab's newer entity APIs, such as Economy V2 and objects, so restrict those in PlayFab's entity policies if you use them.
- IL2CPP metadata is not encrypted. That needs a modified Unity runtime for each Unity version, and it only slows down people reading your code.

Update the game often and raise `MIN_VERSION` each time. A bypass is usually made for one build, so every forced update makes people start again.

Never trust the game with money, items or bans. Keep those on the server.

## Setup

Plan on doing these in order. Dashboards get redesigned now and then, so a button may have moved slightly.

You need:

- Unity 2021.3 or newer with Android Build Support
- A Quest 2, Quest Pro, Quest 3 or Quest 3S
- [Node.js](https://nodejs.org) 22.13 or newer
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
6. Keep the service at **one replica** and leave **Serverless** off. A second copy wouldn't know about the first one's logins.
7. Right-click the service and choose **Attach Volume**. Use `/data` as the mount path. Then add the variable `RAILWAY_RUN_UID` with the value `0`, so the server can write to it.

The volume keeps sessions, strikes, suspensions, queued bans and 30 days of history. Without it the server still works, but forgets them at every restart.

Open `https://YOUR-DOMAIN/health` in a browser. It should show:

```json
{"ok":true}
```

Last, add your address to `server/.env` for the ban command:

```
SERVER_URL=https://YOUR-DOMAIN
```

Without a volume, a redeploy or restart clears active sessions. Games log in again by themselves.

### 7. Lock PlayFab

This stops people from logging in to PlayFab directly and skipping your server.

**Existing games:** this blocks every other client login, including the one in versions players already have. Deloadify also creates a new PlayFab account for each Meta user, so old progress won't appear by itself. Plan the move first, or test on a separate title.

From the `server` folder run:

```bash
npm run lockdown
```

You should see `Done. 160 client APIs are blocked and 14 allowed`. The game can read things like inventories, title data and leaderboards, but can't write, buy, trade or run CloudScript by itself. Your own PlayFab rules stay, and it is safe to run again.

If your game needs another API, such as `PurchaseItem`, `ConsumeItem` or `UpdateUserTitleDisplayName`, add its name to `server/playfab-allow.json` and run the command again. Search your project for `PlayFabClientAPI.` to find what it uses. Remember that a cheater can call anything on that list too. Client logins can't be allowed.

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

Next, find the **Webhooks** section of the same app and create a webhook with these settings:

| Key | Value |
| --- | --- |
| `BaseUrl` | `https://YOUR-DOMAIN/v1/hook` |
| `CustomHttpHeaders` | `{"X-Key": "your PHOTON_KEY"}` |
| `PathBeforeJoin` | `before` |
| `PathCreate` | `create` |
| `PathJoin` | `join` |
| `PathLeave` | `leave` |
| `PathClose` | `close` |

Leave `IsPersistent` off. These tell your server who shares a room, so only roommates' reports count. `PathBeforeJoin` lets it refuse players whose checks stopped.

Photon doesn't call `PathCreate` when `JoinOrCreateRoom` makes the room, so reports by or about that room's creator won't count. Use `CreateRoom` and `JoinRoom` where you can.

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

- **Move Rooms** takes honest players to a new hidden room when someone's checks stop. The new room keeps the custom properties and player limit, but objects are created again as in any new room. If your code joins a room in `OnConnectedToMaster`, skip that while `RoomMove.Active` is true. If your code loads a menu in `OnLeftRoom`, skip that too.
- **Leave Unsafe** leaves any room without published user IDs, because nobody can be checked there. If every room kicks you out, you forgot `PublishUserId`.

Finally, open your networked player prefab and add the **MotionGuard** component to the object with its `PhotonView`:

1. Set **Tracked** to the player's head or body.
2. Set **Max Speed** a little above the fastest legal movement in your game, in metres per second. Include falling, vehicles and launch pads.
3. Add your spawn and teleport points to **Respawns**. Landing within 3 metres of one is never counted as a teleport. Three other jumps in two minutes are reported.
4. For long arms, fill in **Head**, **Left Hand** and **Right Hand**, and set **Max Reach** a little above your longest legal arm length, in metres.
5. For flying, set **Ground** to the layers players can stand on or climb. For noclip, set **Walls** to solid layers. Leave them empty if your game has flying or lets hands and heads pass through walls.

Reports show up in the Railway logs as `player_report`. Nobody is removed automatically yet. You turn that on in [Before you release](#before-you-release).

Last, add **RpcGuard** next to `RoomGuard` and check your RPCs. In PUN a modified game can send any RPC to any object, so every RPC that matters needs a line like these:

```csharp
[PunRPC]
void SetColor(int color, PhotonMessageInfo info)
{
    if (!RpcGuard.Owns(info, photonView)) return;
    ApplyColor(color);
}

[PunRPC]
void Tag(PhotonMessageInfo info)
{
    if (!RpcGuard.Rate(info, "tag", 2)) return;
    if (!RpcGuard.Near(info, transform.position, 3)) return;
    BecomeTagged();
}
```

`Owns` checks that the sender owns the object, `Near` checks how far away the sender is, and `Rate` limits calls per second. Never decide something only because the sender is the master client, since a modified game can become master. Players who keep failing are reported. The component itself reports players who send more than **Max Events** a second.

### 11. Test on a headset

1. Build a normal APK, with **Development Build** off.
2. Install it on your Quest. `ALLOW_SIDELOAD` is `true` for now, so a copy you install yourself is accepted if it has the right signature. `SCAN_MODE` is `watch`, so scan problems are logged but don't stop you.
3. Start the game while watching the Railway deploy logs.

If the game opens, attestation, PlayFab and the scan all work. If not, the log has a line with the exact reason. Look it up in [Fixing problems](#fixing-problems).

Play for at least 15 minutes on every headset model you support, then search the logs for `suspicious`. On a normal headset there should be none. If there are some, see [False alarms](#false-alarms) before you turn blocking on.

## Using it in your game

| Code | What it does |
| --- | --- |
| `await Guard.Login()` | Runs the full check. The loading screen does this for you. |
| `Guard.PlayerId` | The player's PlayFab ID, also used as their Photon user ID |
| `await PhotonLogin.Connect()` | Gets a new ticket and connects PUN |
| `Guard.Report(playerId, "fly")` | Reports a player your own code caught cheating |
| `await Guard.Claim("daily")` | Asks the server for a reward |
| `RpcGuard.Owns`, `Near`, `Rate` | Refuse bad RPCs, see step 10 |
| `RoomMove.Active` | True while players are moving to a new room |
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

### Lock game content

Locked files are encrypted, and the game only gets the key after your server accepts the headset. If you lock something the game can't run without, a copy with Deloadify removed won't work, even offline.

1. Add `CONTENT_KEY` to `server/.env` and Railway, with the same value of at least 32 random characters. New setups already have one.
2. Keep the original files outside your `Assets` folder, so they don't end up in the build. From the `server` folder run:

```bash
npm run lock -- 1.4.0 PROJECT/Assets/StreamingAssets/Deloadify shop.json weapons.bundle
```

3. Load them in the game:

```csharp
var data = await Vault.Load("weapons.bundle");
var bundle = AssetBundle.LoadFromMemory(data);
```

The version must match the game's version exactly, because every version has its own key. Run the command again for every release. Files are opened in memory, so lock small important ones instead of your whole game.

Someone who gets past the headset check once can still copy the key for that version. Never put secrets in a locked file.

## Banning players

Run these from the `server` folder. The player ID is the PlayFab ID.

Ban for 24 hours:

```bash
npm run ban -- PLAYER_ID --reason "Speed hacks" --hours 24
```

Ban forever:

```bash
npm run ban -- PLAYER_ID --reason "Speed hacks"
```

A ban covers the PlayFab account, the Meta account and the headset. If family members share the headset, add `--account-only` so they can keep playing.

If PlayFab is down, the command fails, but the accounts your server knows are already blocked. Run it again later to finish the ban. Bans made in PlayFab's own website also work, and reach players who are in the game at their next full check.

Add `--later` to queue a ban instead. Cheaters then can't tell which cheat got them caught. Ban everyone in the queue with:

```bash
npm run ban -- --wave
```

The [dashboard](#the-dashboard) can do all of this too.

Undo a ban:

```bash
npm run ban -- PLAYER_ID --undo --ban-id BAN_ID
```

Headset bans go on your server's own list, which works right away. That list lasts up to 30 days, because Meta gives each headset a new ID every 30 days.

For longer headset bans, request **Device Ban** in Meta's Data Use Checkup. Once it is approved, the same command also bans the headset with Meta and prints a `banId`. Save it, because you need it to undo that ban. Otherwise leave out `--ban-id`.

Failed checks never ban anyone automatically. The player is only refused, so a false alarm can't cost someone their account.

## The dashboard

Open `https://YOUR-DOMAIN/admin` and enter your `ADMIN_KEY`.

- **Not safe yet** lists settings that leave a way in, such as open PlayFab logins or players in Photon without Deloadify.
- **Players to review** lists everyone with failed checks or reports in the last 30 days, highest score first. The score only sorts the list and never bans anyone. Names starting with `meta-` never got past their first check, so they have no account to ban.
- **Show clips** replays the last few seconds of movement before a `MotionGuard` report, from above and from the side. Clips come from another player's game, so treat them as a witness, not proof.
- **Recheck now** gives a player three minutes to pass a new full check.
- **Kick** suspends the player and headset for 30 minutes. The player's game notices within about a minute.
- **Last 14 days** counts logins, failed checks, reports and bans.

### Live scan rules

When a new cheat appears, add part of its file or thread name under **Live scan rules**, for example `libcheatmenu`. Players pick it up at their next full check, with no game update.

Start every rule on `watch`. It then only shows who matched. Look at the results for a day, because a word that is too short can match normal system files. Then save the same rule again on `block`. `block` only refuses players when `SCAN_MODE` is `block` too.

### Team

Don't share `ADMIN_KEY`. Create a key for each person under **Team** instead. It is shown once.

| Role | Can do |
| --- | --- |
| `viewer` | See players, counts and clips |
| `moderator` | Also recheck, kick, ban and unban |
| `owner` | Also change rules, team and protected files, and see what staff did |

### Protected files

Meta checks the APK, but large games also ship `.obb` files. After each release build, send their fingerprints to your server from the `server` folder:

```bash
npm run files -- 1.4.0 main.1.com.studio.game.obb
```

Use the exact version name from Unity and the exact file name on the headset. List every `.obb` file of that version in one command. Versions without fingerprints skip this check, and so do games without `.obb` files.

### Alerts

To get failed checks, reports and suspensions in Discord, create a webhook in the settings of a private channel and put its address in the Railway variable `ALERT_URL`. The same player and problem is only sent once every 10 minutes.

Rules, team keys and fingerprints need the volume from step 6. Without it they are lost at every restart.

## Before you release

1. Open **Distribution > Release Channels** in the Meta dashboard. Upload the build to a test channel, such as ALPHA, with Meta Quest Developer Hub, and invite yourself.
2. In Railway, set `ALLOW_SIDELOAD` to `false`.
3. Set `SCAN_MODE` to `block`, once your own headsets show no `suspicious` lines.
4. Set `REPORTS_TO_KICK` to `3` if you want players and their headsets suspended for 30 minutes after three different headsets in the same room report them. This needs the webhooks from step 8. Watch the `player_report` lines first to be sure your speed limit is fair. A group of friends could abuse this, so use a higher number in big rooms.
5. Delete `DEV_KEY` from Railway. Editor login stops working, which is the point.
6. Uninstall your sideloaded copy, install the game from the channel and check that it opens.
7. Install the APK by hand and check that it is now refused.
8. Check in Photon that anonymous clients are off and unavailable authentication rejects players.
9. Make sure no secret is in your Unity project. The game needs only the server URL and the public app IDs.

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
| `root:`, `hooks:`, `libs:`, `exec:` or `patched:` | The scan found the item listed. See [False alarms](#false-alarms) if it is your own headset. |
| `scan missed the ... decoy` | The scan was tampered with, or the headset blocked it. |
| `locked after repeated failed scans` | Five failed scans in an hour. Wait an hour, or restart the server while testing. |
| `too many accounts on one headset` | More than five accounts used it within a day. |
| `device scan did not finish` | The headset blocked part of the scan. Note the model and OS version, and keep `SCAN_MODE` on `watch`. |
| `PlayFab ... NotAuthorized` | `PLAYFAB_SECRET` or `PLAYFAB_TITLE_ID` is wrong. |
| `key does not match PHOTON_KEY` | Fix the `key` value in the Photon dashboard. |
| Photon says `Login required` | The ticket was already used or is over 60 seconds old. Call `PhotonLogin.Connect()` for every new connection. |
| `Editor login refused` | `DEV_KEY` in **Deloadify > Setup** doesn't match Railway. |
| `Could not verify your Meta account` | Check the App ID in Unity, and that the account owns the app or is invited to its channel. |
| `Set PublishUserId = true` | Add it to the `RoomOptions` where the room is created. |
| `intruder` | Someone was in Photon without an active session. Check that anonymous clients are off in step 8. |
| `evasion` | A new account tried to log in on a banned headset. It was refused. |
| `ban_check_skipped` | PlayFab didn't answer during a recheck. Your server's own ban list still applied. |
| `rule:` | A live rule on `block` matched. If it is wrong, remove it in the dashboard. |
| `files:` | An OBB file doesn't match its fingerprint. Run `npm run files` again if you rebuilt that version. |
| `report is incomplete` | The build and server are from different versions. |
| `webhook X-Key does not match` | Fix `CustomHttpHeaders` in the Photon webhook. |
| `player_report` with `"counted":false` | The reporter's room is unknown. Check the webhooks in step 8. |
| `request is not signed by this headset` | The build and server are from different versions, or someone copied a JWT. |
| `Cannot write to` | Add `RAILWAY_RUN_UID` = `0`, or check the volume's mount path. |
| `PlayFab ... NotAuthorizedByTitle` in the game | The API is locked. Add it to `server/playfab-allow.json` and run the lockdown again. |
| `reward_unpaid` | PlayFab didn't confirm the payment. Check the player's balance before paying by hand. |
| Everyone gets `busy` | More than 120 requests a minute came from one address. |

### False alarms

Every `suspicious` line names what was found. If it shows up on a normal, unmodified headset:

- `root:`, `hooks:` or `libs:`: remove the matching name from the lists at the top of `Plugins/Android/deloadify.c`, then publish an update.
- `exec:` or `patched:`: another plugin in your game probably creates or changes code while running. Remove plugins one at a time to find it.

Until it is fixed, leave `SCAN_MODE` on `watch`. Meta's checks still block people in that mode.

Meta allows 100 attestations an hour and 200 a day per headset. Normal play uses about seven an hour, but restarting the game constantly while testing can reach the limit.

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
| `SCAN_MODE` | No | `watch` only logs scan problems. `block`, the default, refuses them. |
| `REPORTS_TO_KICK` | No | Different headsets needed to suspend a player. Empty or `0` never suspends. |
| `ALERT_URL` | No | Discord webhook address for alerts |
| `CONTENT_KEY` | No | Makes the keys for locked content. Changing it breaks files you already locked. |
| `DATA_DIR` | No | Folder for saved history. Railway volumes are found by themselves. |
| `MIN_VERSION` | No | Refuses older game versions, for example `1.4.0` |

### Project layout

```
Dockerfile          Railway build
server/src          Login, attestation, JWT, Photon and PlayFab
server/scripts      Setup, PlayFab lockdown, file fingerprints and bans
server/playfab-allow.json  PlayFab calls the game may make
server/test         Server tests
Unity/Deloadify     Drag this into Assets
tests               Scanner test for Linux
```

Run the server tests from the `server` folder:

```bash
npm test
```

Run the scanner test on Linux from the main folder:

```bash
cc -o scanner-test tests/scanner.c Unity/Deloadify/Plugins/Android/deloadify.c -lpthread && ./scanner-test
```
