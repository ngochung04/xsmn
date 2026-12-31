package io.github.ngochung04.xsmn;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Downloads a newer APK of this app and hands it to the system installer. The user confirms there,
 * and Android refuses an APK that is not signed with the same key.
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {

    @PluginMethod
    public void current(PluginCall call) {
        try {
            Context context = getContext();
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("version", info.versionName);
            call.resolve(result);
        } catch (PackageManager.NameNotFoundException error) {
            call.reject("Could not read the app version", error);
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        String version = call.getString("version");
        if (url == null || !url.startsWith("https://") || version == null) {
            call.reject("An https url and a version are required");
            return;
        }
        // plugin calls share one thread, which must not wait for the network
        new Thread(() -> {
            try {
                if (!isUpdate(apkFile(), version)) {
                    File part = new File(getContext().getCacheDir(), "update.apk.part");
                    fetch(url, part);
                    if (!isUpdate(part, version) || !part.renameTo(apkFile())) {
                        throw new IOException("Not a usable APK of this app");
                    }
                }
                call.resolve();
            } catch (IOException | RuntimeException error) {
                call.reject("Could not download the update", error);
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(
                FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apkFile()),
                "application/vnd.android.package-archive"
            );
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            // the first time, Android itself asks to allow installs from this app
            getActivity().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("Could not open the installer", error);
        }
    }

    private File apkFile() {
        return new File(getContext().getCacheDir(), "update.apk");
    }

    private boolean isUpdate(File file, String version) {
        PackageInfo info = getContext().getPackageManager().getPackageArchiveInfo(file.getPath(), 0);
        return info != null && getContext().getPackageName().equals(info.packageName) && version.equals(info.versionName);
    }

    private static void fetch(String url, File target) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        try {
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
                throw new IOException("HTTP " + connection.getResponseCode());
            }
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[8192];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    out.write(buffer, 0, count);
                }
            }
        } finally {
            connection.disconnect();
        }
    }
}
