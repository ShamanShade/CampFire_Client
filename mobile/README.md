# Campfire phone apps

The website (`../web`) packaged as Android and iPhone apps with [Capacitor](https://capacitorjs.com).
GitHub builds them on every push that touches `web/` or `mobile/` (`.github/workflows/mobile.yml`).
Publishing to Google Play and the App Store: see [../MOBILE.md](../MOBILE.md).

Building by hand (needs Node 22, Python 3, and Android Studio or Xcode):

```
npm ci
npm run sync          # copies the website into www/ and the native projects
npx cap open android  # or: npx cap open ios
```

- `android/app/src/main/java/.../CallService.java` keeps voice going in the background ("In a call").
- `store/` has the Google Play icon and feature graphic.
