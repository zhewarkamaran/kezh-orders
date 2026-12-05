# Kezh orders — Android app

Source of the Android wrapper (Trusted Web Activity) for the Kezh orders web app at
https://zhewarkamaran.github.io/kezh-orders/

- `android/` — Gradle project (package `iq.kezh.orders`).
- `.github/workflows/android.yml` — builds an unsigned APK on every push and attaches it to a release.
  The APK is then signed with the factory's private key (kept offline, never in this repository)
  and published at https://zhewarkamaran.github.io/kezh-orders/kezh-orders.apk
- `firestore.rules` — the database security rules that are live in the Firebase project `kezh-orders`.
