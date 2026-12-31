# Releasing

Run this from a clean checkout of the branch to release:

```sh
npm run release -- patch
```

Use `minor` or `major` instead of `patch` when appropriate; omitting the bump defaults to `patch`. The version increments from the greater of `package.json` and the highest local `vX.Y.Z` tag. The script updates the version, commits, tags as `vX.Y.Z`, and pushes the branch and tag to `origin`.

The script finds out by itself what has to be built:

| Changed since the last release | What happens |
| --- | --- |
| Web app only | New web bundle (OTA). The APK of the last build is attached to the new release again |
| `android/`, `capacitor.config.ts` or a Capacitor plugin | New web bundle and a new APK |
| Only `worker/`, `docs/`, `scripts/` or `.github/` | No release. A push to `main` deploys the Worker if `worker/` changed |

So the web bundle and the APK have their own versions: `versionName` and `versionCode` in `android/app/build.gradle` only change when the APK does, and then `versionName` becomes the version of that release. Release `v0.0.20` can contain `xsmn-0.0.15.apk`. An app installed from it updates to the newest web bundle when it starts.

When a release contains a newer APK than the installed one, the app downloads it and shows a notice; the user confirms the installation in the Android installer. APKs up to 0.0.15 cannot do that, so there the notice opens the download in the browser.

Add `--force` to release although nothing in the app changed.

Preview without changing files or pushing:

```sh
npm run release -- patch --dry-run
```

The tag starts two workflows. The OTA workflow builds the web bundle and publishes it as a GitHub Release. The Android workflow attaches the APK to that release: it looks for `xsmn-<versionName>.apk` in earlier releases, and builds and signs a new one only when there is none. Building needs two repository secrets (Settings > Secrets and variables > Actions):

- `ANDROID_KEYSTORE_BASE64`: the keystore file, base64 encoded. The key alias is `xsmn`.
- `ANDROID_KEYSTORE_PASSWORD`: the password of the keystore and its key.

Keep the keystore and its password backed up outside this repository. Android only installs an update over an app signed with the same key, so losing it means every user has to uninstall first. An app installed from an older debug APK also has to be uninstalled once.

## API token

The app sends `Authorization: Bearer <token>` to the `xsmn-api` Worker. The token is baked into the web build from `VITE_API_TOKEN`, which both workflows read from the `API_TOKEN` repository secret. Local builds read it from `.env`. Anyone can extract it from the public APK or OTA bundle, so it only deters casual use of the API.

The Worker checks the token only when its own `API_TOKEN` secret is set. The Worker workflow copies it from the same repository secret on every deploy, so there is no second value to manage. Turn it on in this order, otherwise installed apps stop loading results:

1. Leave the `API_TOKEN` repository secret unset and release. This deploys a Worker that accepts the `Authorization` header but does not require it.
2. Once the Worker workflow has succeeded, add the `API_TOKEN` repository secret and release again with `--force`. This ships the token in the app.
3. Wait until installed apps have updated, then run the Worker workflow by hand (Actions > Worker > Run workflow). The Worker requires the token from then on, and older app versions get a 401.

Any push that changes `worker/` between steps 2 and 3 also turns enforcement on.

To turn enforcement off again, delete the `API_TOKEN` repository secret, then run `npx wrangler secret delete API_TOKEN` in `worker/`.

## Worker

A push to `main` that changes `worker/` tests and deploys the Worker. It needs one repository secret, `CLOUDFLARE_API_TOKEN`: create it in the Cloudflare dashboard (My Profile > API Tokens) from the "Edit Cloudflare Workers" template, limited to the account that owns `xsmn-api`.
