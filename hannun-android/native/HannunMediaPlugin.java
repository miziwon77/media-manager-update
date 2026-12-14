package com.teamhannun.hannun;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Size;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 한눈 안드로이드: 휴대폰의 사진·영상 목록(MediaStore)과 썸네일을 화면에 넘겨 줌.
 * 화면은 content:// 주소를 Capacitor.convertFileSrc 로 바꿔 원본을 직접 보여 줌.
 */
@CapacitorPlugin(
    name = "HannunMedia",
    permissions = {
        @Permission(alias = "media13", strings = { Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class HannunMediaPlugin extends Plugin {
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    private String alias() { return Build.VERSION.SDK_INT >= 33 ? "media13" : "storage"; }

    private boolean granted() { return getPermissionState(alias()) == PermissionState.GRANTED; }

    @PluginMethod
    public void ensurePermission(PluginCall call) {
        if (granted()) { JSObject r = new JSObject(); r.put("granted", true); call.resolve(r); return; }
        requestPermissionForAlias(alias(), call, "permCb");
    }

    @PermissionCallback
    private void permCb(PluginCall call) {
        JSObject r = new JSObject();
        boolean ok = granted();
        // 안드로이드 14 이상에서 '일부 사진만 허용'을 고른 경우도 목록은 읽을 수 있음
        if (!ok && Build.VERSION.SDK_INT >= 34) {
            ok = getContext().checkSelfPermission("android.permission.READ_MEDIA_VISUAL_USER_SELECTED") == android.content.pm.PackageManager.PERMISSION_GRANTED;
            r.put("partial", ok);
        }
        r.put("granted", ok);
        call.resolve(r);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception ignored) {}
        call.resolve();
    }

    /* ---- 자동 업데이트: 새 APK를 받아 확인값(sha256)을 검사한 뒤 안드로이드 설치 화면을 엶 ---- */
    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(r);
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        final String url = call.getString("url", "");
        final String sha = call.getString("sha256", "");
        pool.execute(() -> {
            File dir = new File(getContext().getCacheDir(), "upd");
            dir.mkdirs();
            File out = new File(dir, "hannun-update.apk");
            try {
                HttpURLConnection c = null;
                String u = url;
                for (int hop = 0; hop < 5; hop++) {
                    c = (HttpURLConnection) new URL(u).openConnection();
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(15000); c.setReadTimeout(30000);
                    int code = c.getResponseCode();
                    if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) { u = new URL(new URL(u), c.getHeaderField("Location")).toString(); c.disconnect(); continue; }
                    if (code != 200) { call.reject("HTTP " + code); return; }
                    break;
                }
                long total = c.getContentLengthLong(), got = 0, lastSent = 0;
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); FileOutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) {
                        os.write(buf, 0, n); md.update(buf, 0, n); got += n;
                        if (got - lastSent > 262144) { lastSent = got; JSObject ev = new JSObject(); ev.put("got", got); ev.put("total", total); notifyListeners("updProgress", ev); }
                    }
                }
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest()) hex.append(String.format("%02x", b));
                if (sha != null && !sha.isEmpty() && !sha.equalsIgnoreCase(hex.toString())) { out.delete(); call.reject("확인값이 맞지 않습니다"); return; }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve();
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void openWith(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            String mime = call.getString("mime", "");
            i.setDataAndType(Uri.parse(call.getString("uri", "")), mime == null || mime.isEmpty() ? "*/*" : mime);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void list(PluginCall call) {
        pool.execute(() -> {
            try {
                JSArray items = new JSArray();
                query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, false, items);
                query(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true, items);
                JSObject r = new JSObject();
                r.put("items", items);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("list failed: " + e.getMessage());
            }
        });
    }

    private void query(Uri base, boolean video, JSArray out) {
        ContentResolver cr = getContext().getContentResolver();
        boolean q = Build.VERSION.SDK_INT >= 29;
        String[] proj = q
            ? new String[] { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_TAKEN, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.MIME_TYPE }
            : new String[] { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATA, MediaStore.MediaColumns.SIZE,
                "datetaken", MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.MIME_TYPE };
        try (Cursor c = cr.query(base, proj, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                long id = c.getLong(0);
                String name = c.getString(1);
                if (name == null) continue;
                String rel;
                if (q) rel = c.getString(2);
                else {
                    String data = c.getString(2);
                    rel = "";
                    if (data != null) {
                        int i = data.indexOf("/0/");
                        String s = i >= 0 ? data.substring(i + 3) : data;
                        int j = s.lastIndexOf('/');
                        rel = j > 0 ? s.substring(0, j + 1) : "";
                    }
                }
                long size = c.getLong(3);
                long taken = c.isNull(4) ? 0 : c.getLong(4);
                long mod = c.isNull(5) ? 0 : c.getLong(5) * 1000L;
                JSObject o = new JSObject();
                o.put("id", id);
                o.put("k", video ? "video" : "image");
                o.put("name", name);
                o.put("rel", rel == null ? "" : rel);
                o.put("size", size);
                o.put("date", taken > 0 ? taken : mod);
                o.put("mime", c.getString(6));
                o.put("uri", ContentUris.withAppendedId(base, id).toString());
                out.put(o);
            }
        }
    }

    @PluginMethod
    public void thumb(PluginCall call) {
        final long id = call.getLong("id", -1L);
        final boolean video = Boolean.TRUE.equals(call.getBoolean("video", false));
        final int size = Math.max(64, Math.min(1024, call.getInt("size", 384)));
        pool.execute(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "th");
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, (video ? "v" : "i") + id + "_" + size + ".jpg");
                if (!f.exists() || f.length() == 0) {
                    Uri base = video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                    Uri uri = ContentUris.withAppendedId(base, id);
                    Bitmap b;
                    if (Build.VERSION.SDK_INT >= 29) {
                        b = getContext().getContentResolver().loadThumbnail(uri, new Size(size, size), null);
                    } else if (video) {
                        b = MediaStore.Video.Thumbnails.getThumbnail(getContext().getContentResolver(), id, MediaStore.Video.Thumbnails.MINI_KIND, null);
                    } else {
                        b = MediaStore.Images.Thumbnails.getThumbnail(getContext().getContentResolver(), id, MediaStore.Images.Thumbnails.MINI_KIND, null);
                    }
                    if (b == null) { call.resolve(new JSObject()); return; }
                    File tmp = new File(dir, f.getName() + ".tmp");
                    try (FileOutputStream os = new FileOutputStream(tmp)) { b.compress(Bitmap.CompressFormat.JPEG, 82, os); }
                    tmp.renameTo(f);
                }
                JSObject r = new JSObject();
                r.put("path", f.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) {
                call.resolve(new JSObject());
            }
        });
    }
}
