# Campfire on Google Play and the App Store

The phone apps are the website (`web/`) packaged with Capacitor (`mobile/`). GitHub builds them
on every push (`.github/workflows/mobile.yml`), so you don't need Android Studio or a Mac.

- **Right now:** every build puts an installable **Campfire.apk** on the
  [mobile pre-release](https://github.com/ShamanShade/CampFire_Client/releases/tag/mobile).
  Open that page on an Android phone, tap the file, and allow installs from your browser.
- **Google Play and the App Store:** follow the steps below once. After that, every push sends a
  new build to Google Play (internal testing) and to TestFlight automatically.

Things both stores check that are already in the app: agreeing to rules on sign-up, reporting
messages and people, blocking, a word filter, deleting your account in the app, a privacy policy
(`https://shamanshade.github.io/CampFire_Client/privacy.html`) and a contact.

**Before you submit:** in the desktop app, **Admin > Rules and contact...**, set a contact email
(both stores want a real one), and keep the server online all the time (the Vultr server).

---

## 1. Make a test account for the reviewers

Both stores' reviewers log in to try the app. Make an account for them, e.g. `appreview` with a
long password, and make sure people can sign up (Admin > Sign-ups: "Anyone can make an account",
or give the reviewers an invite code in the notes). Put something in #general so it isn't empty.

## 2. Google Play

1. **Developer account:** <https://play.google.com/console>, one-time $25, with ID verification.
   *New personal accounts must run a closed test with at least 12 testers for 14 days in a row
   before the app can go to production.* Start that as early as you can.
2. **Upload key** (keeps your updates yours). On your PC, with Java installed
   (`winget install Microsoft.OpenJDK.21`), in PowerShell:
   ```
   keytool -genkeypair -v -keystore campfire-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias campfire
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("campfire-upload.jks")) | Set-Clipboard
   ```
   Keep `campfire-upload.jks` and its password somewhere safe (not in the repo).
3. **GitHub secrets** (repo > Settings > Secrets and variables > Actions > New repository secret):
   | Name | Value |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | what the second command copied |
   | `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
   | `ANDROID_KEY_ALIAS` | `campfire` |
   | `ANDROID_KEY_PASSWORD` | the key password (the same one, unless you typed a different one) |

   Then re-run **Mobile apps** (Actions tab > Mobile apps > Run workflow). The pre-release now also
   has **Campfire.aab**, signed with your key.
4. **Create the app** in Play Console: name *Campfire*, app, free. Go to *Test and release >
   Testing > Internal testing*, create a release, and upload **Campfire.aab** by hand (Google wants
   the very first one uploaded by hand). Accept *Play App Signing*.
5. **App content** (Play Console > Policy > App content):
   - *Privacy policy:* `https://shamanshade.github.io/CampFire_Client/privacy.html`
   - *App access:* "All or some functionality is restricted" > the reviewer account from step 1.
   - *Ads:* no ads.
   - *Content rating:* fill in the questionnaire. Say yes to "users can interact / exchange messages"
     and "users can share content".
   - *Target audience:* 13 and over (the app isn't for children).
   - *Data safety:* collected = username and password (account), messages and photos/files
     (app activity, user content), IP address (for abuse prevention). Not shared, encrypted in
     transit (the app uses HTTPS), users can ask for deletion (in the app). No ads, no analytics.
   - *Foreground service:* Campfire uses a *microphone* foreground service so voice calls keep
     working when you switch apps. Google asks for a short video: record joining a voice channel,
     going to the home screen, and still talking.
6. **Store listing:** short description, full description, the icon (`mobile/store/icon-512.png`),
   the feature graphic (`mobile/store/feature-graphic.png`) and at least 2 phone screenshots
   (take them on your phone).
7. **Closed test:** *Testing > Closed testing*, add 12+ testers (their Google accounts' emails or a
   Google Group), share the opt-in link, and keep them opted in for 14 days. Then *Apply for
   production*.
8. **Automatic uploads (optional):** Play Console > Setup > API access: create a service account
   with "Release manager" permission, download its JSON key, and add it as the secret
   `PLAY_SERVICE_ACCOUNT_JSON`. Every push then uploads a draft to internal testing.

## 3. App Store (iPhone)

1. **Apple Developer Program:** <https://developer.apple.com/programs/>, $99/year. No Mac needed.
2. **App Store Connect > Apps > +** New App: iOS, name *Campfire*, bundle ID
   `io.github.shamanshade.campfire` (register it first under *Certificates, Identifiers & Profiles >
   Identifiers* if it isn't listed), SKU `campfire`.
3. **API key** so GitHub can sign and upload: App Store Connect > Users and Access > Integrations >
   App Store Connect API > Team Keys > **+**, role **Admin**. Download the `.p8` (only once!).
4. **GitHub secrets:**
   | Name | Value |
   |---|---|
   | `APPLE_API_KEY_ID` | the key's ID |
   | `APPLE_API_ISSUER_ID` | the Issuer ID shown above the keys |
   | `APPLE_API_KEY_P8` | the whole text of the `.p8` file |
   | `APPLE_TEAM_ID` | your Team ID (developer.apple.com > Account > Membership) |

   Re-run **Mobile apps**. The build shows up in App Store Connect > TestFlight after Apple
   processes it (10-30 minutes). Install it on your iPhone with the TestFlight app.
5. **App information:** privacy policy URL (above), category *Social Networking*, age rating
   questionnaire (user-generated content: yes; this gives a 13+ or higher rating).
6. **App Privacy:** data collected = contact info? no; user content (messages, photos, audio for
   calls - not stored), identifiers (username), not used for tracking.
7. **Version page:** screenshots (6.9" iPhone, at least 1), description, keywords, support URL
   (`https://github.com/ShamanShade/CampFire_Client/issues` works), pick the TestFlight build.
8. **Review notes:** the reviewer account from step 1, and: "Campfire is a chat app for friend
   groups: text channels, direct messages, voice and video calls. Report: press and hold a
   message > Report. Block: press and hold a person > Block. Moderators see reports in Settings >
   Reports. Delete account: Settings > Delete account."
9. **Submit for review.**

### Apple's biggest risk: "just a website" (guideline 4.2)

Apple rejects apps that feel like a website in a box. Campfire has native permissions, background
voice and notifications, which helps. **Push notifications** (next to add, needs a free Firebase
project) help most. If Apple rejects for 4.2, reply in App Store Connect explaining the voice and
video calling, and we can add more native features.

## Known limits on phones

- **Screen sharing** isn't possible from phones (browsers inside apps can't capture the screen),
  but phones can watch other people's screen shares and cameras.
- **Notifications** only arrive while the app is running (in the background is fine on Android).
  Real push notifications, when the app is closed, are the next step.
- **iPhone:** voice keeps going in the background, but iOS may pause the microphone when the phone
  is locked during a call.
