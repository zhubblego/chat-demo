package com.chatdemo.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Log;
import android.view.ViewGroup;
import android.widget.Toast;
import androidx.core.content.ContextCompat;
import com.chatdemo.app.airplay.capture.ProjectionPermissionManager;
import com.chatdemo.app.airplay.model.CastingState;
import com.chatdemo.app.airplay.model.CastingStatusBus;
import com.chatdemo.app.airplay.service.ScreenCastingService;
import com.chatdemo.app.assistant.AssistantLogger;
import com.chatdemo.app.assistant.AssistantService;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 安卓壳：通过 HTTPS 本地资源域加载 dist 静态产物，使页面处于安全上下文（麦克风、Cache API 可用）。
 */
public class MainActivity extends Activity {
    private static final String TAG = "ChatDemo";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + APP_HOST + "/www/index.html";
    private static final int REQUEST_FILE_CHOOSER = 1001;
    private static final int REQUEST_AUDIO_PERMISSION = 1002;
    private static final int REQUEST_SCREEN_CAPTURE = 1003;
    private static final int REQUEST_CAST_NOTIFICATIONS = 1004;
    private static final int REQUEST_ASSISTANT_MIC = 1005;
    private static final int REQUEST_ASSISTANT_NOTIFICATION = 1006;
    private static final int REQUEST_ASSISTANT_CAPTURE = 1007;

    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    private PermissionRequest pendingAudioRequest;
    private boolean pendingCastStart = false;
    private boolean castRequestPending = false;
    private String pendingAssistantConfig = null;
    private boolean pendingAssistantFullScreen = false;
    private boolean pendingAssistantStart = false;
    private Intent pendingAssistantServiceIntent = null;
    private boolean activityResumed = false;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private volatile boolean updateDownloading = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        AssistantLogger.init(getApplicationContext());
        installUncaughtExceptionLogger();
        AssistantLogger.info("MainActivity", "onCreate");

        webView = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        root.addView(
                webView,
                new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new AppBridge(), "ChatDemoAndroid");
        webView.addJavascriptInterface(new CastBridge(this), "ChatDemoCast");
        webView.addJavascriptInterface(new AssistantBridge(this), "ChatDemoAssistant");
        webView.addJavascriptInterface(new AssistantLogBridge(this), "ChatDemoLog");
        webView.setWebViewClient(new LocalAssetWebViewClient());
        webView.setWebChromeClient(new AppChromeClient());
        webView.setDownloadListener(
                (url, userAgent, contentDisposition, mimetype, contentLength) -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (ActivityNotFoundException ignored) {
                        Log.w(TAG, "No activity to open download: " + url);
                    }
                });

        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(START_URL);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    private void installUncaughtExceptionLogger() {
        final Thread.UncaughtExceptionHandler previous =
                Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(
                (thread, throwable) -> {
                    try {
                        AssistantLogger.error(
                                "Crash", "Uncaught in " + thread.getName(), throwable);
                    } catch (Throwable ignored) {
                    }
                    if (previous != null) {
                        previous.uncaughtException(thread, throwable);
                    } else {
                        android.os.Process.killProcess(android.os.Process.myPid());
                    }
                });
    }

    public void sendLogUploadResult(String payload) {
        runOnUiThread(
                () -> {
                    if (webView != null) {
                        String script =
                                "window.__chatDemoLog && window.__chatDemoLog.onUpload("
                                        + JSONObject.quote(payload)
                                        + ")";
                        webView.evaluateJavascript(script, null);
                    }
                });
    }

    @Override
    protected void onPause() {
        AssistantLogger.info("MainActivity", "onPause");
        activityResumed = false;
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        AssistantLogger.info("MainActivity", "onResume");
        activityResumed = true;
        if (webView != null) {
            webView.onResume();
        }
        // 等 Activity 回到前台再启动带麦克风类型的前台服务，避免 Android 14 后台启动限制
        startPendingAssistantService();
    }

    @Override
    protected void onDestroy() {
        pendingAssistantServiceIntent = null;
        updateExecutor.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        if (webView.canGoBack()) {
            webView.goBack();
            return;
        }
        // 页面处理返回：对话页回到会话首屏并消费，首屏交还系统最小化应用
        webView.evaluateJavascript(
                "(function(){try{return typeof window.__chatDemoHandleBack==='function'&&window.__chatDemoHandleBack()===true}catch(e){return false}})()",
                value -> {
                    if ("true".equals(value)) {
                        return;
                    }
                    runOnUiThread(this::dispatchSystemBack);
                });
    }

    private void dispatchSystemBack() {
        super.onBackPressed();
    }

    /** 申请通知权限与系统屏幕录制授权，再启动投屏前台服务 */
    public void requestStartCasting() {
        if (castRequestPending) {
            return;
        }
        CastingState state = CastingStatusBus.INSTANCE.snapshot().getCastingState();
        if (state != CastingState.IDLE && state != CastingState.ERROR) {
            return;
        }
        castRequestPending = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            pendingCastStart = true;
            requestPermissions(
                    new String[] {Manifest.permission.POST_NOTIFICATIONS},
                    REQUEST_CAST_NOTIFICATIONS);
            return;
        }
        launchProjectionRequest();
    }

    private void launchProjectionRequest() {
        try {
            ProjectionPermissionManager manager = new ProjectionPermissionManager(this);
            startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_SCREEN_CAPTURE);
        } catch (Throwable error) {
            castRequestPending = false;
            Toast.makeText(
                            this,
                            "无法打开系统投屏授权页面：" + error.getMessage(),
                            Toast.LENGTH_LONG)
                    .show();
        }
    }

    public void sendCastingServiceAction(String action) {
        runOnUiThread(
                () -> {
                    try {
                        startService(
                                new Intent(this, ScreenCastingService.class)
                                        .setAction(action));
                    } catch (Throwable error) {
                        Toast.makeText(
                                        this,
                                        "服务未运行：" + error.getMessage(),
                                        Toast.LENGTH_SHORT)
                                .show();
                    }
                });
    }

    public void requestAssistantMicrophone() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        requestPermissions(
                new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST_ASSISTANT_MIC);
    }

    public void requestAssistantNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(
                    new String[] {Manifest.permission.POST_NOTIFICATIONS},
                    REQUEST_ASSISTANT_NOTIFICATION);
        }
    }

    /** 检查悬浮窗、麦克风与通知权限后申请屏幕采集授权并启动助手前台服务 */
    public void requestStartAssistant(String configJson) {
        AssistantLogger.info("MainActivity", "requestStartAssistant");
        if (!Settings.canDrawOverlays(this)) {
            AssistantLogger.warn("MainActivity", "start assistant blocked: overlay permission missing");
            AssistantBridge.publishError("需要先授予悬浮窗权限");
            Toast.makeText(this, "需要先授予悬浮窗权限", Toast.LENGTH_LONG).show();
            return;
        }
        pendingAssistantConfig = configJson;
        try {
            pendingAssistantFullScreen =
                    new JSONObject(configJson).optBoolean("fullScreenShare", false);
        } catch (Throwable error) {
            pendingAssistantFullScreen = false;
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            pendingAssistantStart = true;
            requestPermissions(
                    new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST_ASSISTANT_MIC);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            pendingAssistantStart = true;
            requestPermissions(
                    new String[] {Manifest.permission.POST_NOTIFICATIONS},
                    REQUEST_ASSISTANT_NOTIFICATION);
            return;
        }
        launchAssistantProjection();
    }

    private void launchAssistantProjection() {
        try {
            AssistantLogger.info(
                    "MainActivity",
                    "launching screen capture permission dialog fullScreen="
                            + pendingAssistantFullScreen);
            ProjectionPermissionManager manager = new ProjectionPermissionManager(this);
            Intent intent =
                    pendingAssistantFullScreen
                            ? manager.createFullScreenCaptureIntent()
                            : manager.createUserChoiceCaptureIntent();
            startActivityForResult(intent, REQUEST_ASSISTANT_CAPTURE);
        } catch (Throwable error) {
            pendingAssistantConfig = null;
            pendingAssistantStart = false;
            AssistantLogger.error("MainActivity", "launch project permission failed", error);
            AssistantBridge.publishError("无法打开屏幕录制授权：" + error.getMessage());
        }
    }

    private void startPendingAssistantService() {
        Intent serviceIntent = pendingAssistantServiceIntent;
        if (serviceIntent == null) {
            return;
        }
        pendingAssistantServiceIntent = null;
        try {
            ContextCompat.startForegroundService(this, serviceIntent);
            AssistantLogger.info("MainActivity", "assistant foreground service start requested");
            Toast.makeText(this, "助手已启动，请切换到目标应用", Toast.LENGTH_SHORT).show();
        } catch (Throwable error) {
            AssistantLogger.error("MainActivity", "start assistant service failed", error);
            int resultCode =
                    serviceIntent.getIntExtra(
                            AssistantService.EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
            Intent resultData =
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                            ? serviceIntent.getParcelableExtra(
                                    AssistantService.EXTRA_RESULT_DATA, Intent.class)
                            : getParcelableExtraLegacy(serviceIntent);
            releaseProjectionSession(resultCode, resultData);
            AssistantBridge.publishError("启动助手失败：" + error.getMessage());
            Toast.makeText(this, "启动助手失败：" + error.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private Intent getParcelableExtraLegacy(Intent intent) {
        @SuppressWarnings("deprecation")
        Intent value = intent.getParcelableExtra(AssistantService.EXTRA_RESULT_DATA);
        return value;
    }

    private void releaseProjectionSession(int resultCode, Intent resultData) {
        if (resultCode != Activity.RESULT_OK || resultData == null) {
            return;
        }
        try {
            MediaProjectionManager manager =
                    (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            MediaProjection projection = manager.getMediaProjection(resultCode, resultData);
            if (projection != null) {
                projection.stop();
            }
        } catch (Throwable ignored) {
        }
    }

    public void stopAssistantService() {
        try {
            startService(
                    new Intent(this, AssistantService.class).setAction(AssistantService.ACTION_STOP));
        } catch (Throwable error) {
            AssistantBridge.publishError("停止助手失败：" + error.getMessage());
        }
    }

    public void openOverlayPermissionSettings() {
        try {
            startActivity(
                    new Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:" + getPackageName())));
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_SCREEN_CAPTURE) {
            castRequestPending = false;
            if (resultCode == Activity.RESULT_OK && data != null) {
                Intent serviceIntent =
                        new Intent(this, ScreenCastingService.class)
                                .setAction(ScreenCastingService.ACTION_START)
                                .putExtra(ScreenCastingService.EXTRA_RESULT_CODE, resultCode)
                                .putExtra(ScreenCastingService.EXTRA_RESULT_DATA, data);
                try {
                    ContextCompat.startForegroundService(this, serviceIntent);
                } catch (Throwable error) {
                    CastBridge.publishError("启动投屏服务失败：" + error.getMessage());
                    Toast.makeText(this, "启动投屏服务失败", Toast.LENGTH_LONG).show();
                }
            } else {
                CastBridge.publishError("未获得系统屏幕录制授权，已取消");
            }
            return;
        }
        if (requestCode == REQUEST_ASSISTANT_CAPTURE) {
            String configJson = pendingAssistantConfig;
            pendingAssistantConfig = null;
            pendingAssistantFullScreen = false;
            pendingAssistantStart = false;
            AssistantLogger.info(
                    "MainActivity",
                    "assistant capture result code="
                            + resultCode
                            + " hasData="
                            + (data != null)
                            + " hasConfig="
                            + (configJson != null));
            if (resultCode == Activity.RESULT_OK && data != null && configJson != null) {
                Intent serviceIntent =
                        new Intent(this, AssistantService.class)
                                .setAction(AssistantService.ACTION_START)
                                .putExtra(AssistantService.EXTRA_RESULT_CODE, resultCode)
                                .putExtra(AssistantService.EXTRA_RESULT_DATA, data)
                                .putExtra(AssistantService.EXTRA_CONFIG, configJson);
                pendingAssistantServiceIntent = serviceIntent;
                if (activityResumed) {
                    startPendingAssistantService();
                }
            } else {
                releaseProjectionSession(resultCode, data);
                AssistantBridge.publishError("未获得屏幕录制授权，助手未启动");
                Toast.makeText(this, "未获得屏幕录制授权，助手未启动", Toast.LENGTH_LONG).show();
            }
            return;
        }
        if (requestCode != REQUEST_FILE_CHOOSER || fileChooserCallback == null) {
            return;
        }
        Uri[] result = null;
        if (resultCode == Activity.RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                result = new Uri[count];
                for (int i = 0; i < count; i += 1) {
                    result[i] = data.getClipData().getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                result = new Uri[] {data.getData()};
            }
        }
        fileChooserCallback.onReceiveValue(result);
        fileChooserCallback = null;
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_AUDIO_PERMISSION && pendingAudioRequest != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingAudioRequest.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingAudioRequest.deny();
            }
            pendingAudioRequest = null;
            return;
        }
        if (requestCode == REQUEST_CAST_NOTIFICATIONS && pendingCastStart) {
            pendingCastStart = false;
            if (grantResults.length == 0
                    || grantResults[0] != PackageManager.PERMISSION_GRANTED) {
                Toast.makeText(this, "未授予通知权限，通知栏控制可能不可见", Toast.LENGTH_LONG)
                        .show();
            }
            launchProjectionRequest();
            return;
        }
        if (requestCode == REQUEST_ASSISTANT_MIC && pendingAssistantStart) {
            boolean granted =
                    grantResults.length > 0
                            && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (!granted) {
                pendingAssistantStart = false;
                pendingAssistantConfig = null;
                AssistantBridge.publishError("需要麦克风权限才能语音提问");
                Toast.makeText(this, "需要麦克风权限才能语音提问", Toast.LENGTH_LONG).show();
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                            != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(
                        new String[] {Manifest.permission.POST_NOTIFICATIONS},
                        REQUEST_ASSISTANT_NOTIFICATION);
                return;
            }
            pendingAssistantStart = false;
            launchAssistantProjection();
            return;
        }
        if (requestCode == REQUEST_ASSISTANT_NOTIFICATION && pendingAssistantStart) {
            pendingAssistantStart = false;
            launchAssistantProjection();
        }
    }

    private PackageInfo packageInfo() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0);
        } catch (PackageManager.NameNotFoundException error) {
            return null;
        }
    }

    private int currentVersionCode() {
        PackageInfo info = packageInfo();
        if (info == null) {
            return 0;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return (int) info.getLongVersionCode();
        }
        return info.versionCode;
    }

    private String currentVersionName() {
        PackageInfo info = packageInfo();
        return info == null || info.versionName == null ? "" : info.versionName;
    }

    private class AppBridge {
        @JavascriptInterface
        public int getVersionCode() {
            return currentVersionCode();
        }

        @JavascriptInterface
        public String getVersionName() {
            return currentVersionName();
        }

        @JavascriptInterface
        public void checkUpdate(String serverUrl) {
            updateExecutor.execute(() -> doCheckUpdate(serverUrl));
        }

        @JavascriptInterface
        public void downloadAndInstall(String apkUrl, String sha256) {
            updateExecutor.execute(() -> doDownloadAndInstall(apkUrl, sha256));
        }
    }

    private void sendUpdateCallback(String method, JSONObject payload) {
        if (webView == null) {
            return;
        }
        String script =
                "window.__chatDemoUpdate && window.__chatDemoUpdate."
                        + method
                        + "("
                        + JSONObject.quote(payload.toString())
                        + ")";
        runOnUiThread(
                () -> {
                    if (webView != null) {
                        webView.evaluateJavascript(script, null);
                    }
                });
    }

    private void sendDownloadProgress(String status, int percent, String message) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("status", status);
            payload.put("percent", percent);
            if (message != null && !message.isEmpty()) {
                payload.put("message", message);
            }
            sendUpdateCallback("onProgress", payload);
        } catch (Exception ignored) {
            Log.w(TAG, "Failed to send update progress");
        }
    }

    private void doCheckUpdate(String serverUrl) {
        JSONObject payload;
        HttpURLConnection connection = null;
        try {
            String base = serverUrl == null ? "" : serverUrl.trim();
            if (base.isEmpty()) {
                throw new IllegalArgumentException("请先填写更新服务地址");
            }
            URL baseUrl = new URL(base);
            String protocol = baseUrl.getProtocol();
            if (!"http".equals(protocol) && !"https".equals(protocol)) {
                throw new IllegalArgumentException("更新服务仅支持 http/https");
            }
            base = base.endsWith("/") ? base : base + "/";
            URL manifestUrl = new URL(new URL(base), "api/update/android");
            connection = (HttpURLConnection) manifestUrl.openConnection();
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IOException("更新服务返回 HTTP " + status);
            }
            JSONObject manifest = new JSONObject(readStream(connection.getInputStream()));
            int versionCode = manifest.optInt("versionCode", 0);
            String versionName = manifest.optString("versionName", "");
            String apkPath = manifest.optString("apkUrl", "");
            if (versionCode <= 0 || apkPath.isEmpty()) {
                throw new IOException("更新信息不完整");
            }
            URL apkUrl = new URL(new URL(base), apkPath);
            int currentCode = currentVersionCode();
            payload = new JSONObject();
            payload.put("status", "ok");
            payload.put("currentVersionCode", currentCode);
            payload.put("currentVersionName", currentVersionName());
            payload.put("versionCode", versionCode);
            payload.put("versionName", versionName);
            payload.put("updateAvailable", versionCode > currentCode);
            payload.put("apkUrl", apkUrl.toString());
            payload.put("sha256", manifest.optString("sha256", ""));
            payload.put("size", manifest.optLong("size", 0));
            payload.put("notes", manifest.optString("notes", ""));
        } catch (Exception error) {
            payload = errorPayload(error);
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
        sendUpdateCallback("onCheck", payload);
    }

    private void doDownloadAndInstall(String apkUrl, String expectedSha256) {
        synchronized (this) {
            if (updateDownloading) {
                return;
            }
            updateDownloading = true;
        }
        HttpURLConnection connection = null;
        File tempFile = null;
        try {
            String rawUrl = apkUrl == null ? "" : apkUrl.trim();
            if (rawUrl.isEmpty()) {
                throw new IllegalArgumentException("安装包地址为空");
            }
            URL url = new URL(rawUrl);
            String protocol = url.getProtocol();
            if (!"http".equals(protocol) && !"https".equals(protocol)) {
                throw new IllegalArgumentException("安装包仅支持 http/https");
            }
            File dir = new File(getCacheDir(), "updates");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("无法创建更新目录");
            }
            tempFile = new File(dir, "chat-demo-update.apk.part");
            if (tempFile.exists() && !tempFile.delete()) {
                throw new IOException("无法清理旧的安装包缓存");
            }
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(true);
            connection.setRequestMethod("GET");
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IOException("下载安装包失败：HTTP " + status);
            }
            long total = connection.getContentLengthLong();
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long loaded = 0;
            int lastPercent = -1;
            try (InputStream input = connection.getInputStream();
                    FileOutputStream output = new FileOutputStream(tempFile)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    loaded += read;
                    if (total > 0) {
                        int percent = (int) Math.min(100, loaded * 100 / total);
                        if (percent != lastPercent && (percent % 2 == 0 || percent == 100)) {
                            lastPercent = percent;
                            sendDownloadProgress("downloading", percent, null);
                        }
                    }
                }
            }
            if (loaded <= 0) {
                throw new IOException("下载的安装包为空");
            }
            if (expectedSha256 != null && !expectedSha256.trim().isEmpty()) {
                String actual = bytesToHex(digest.digest());
                if (!actual.equalsIgnoreCase(expectedSha256.trim())) {
                    throw new IOException("安装包校验失败");
                }
            }
            File apkFile = new File(dir, "chat-demo-update.apk");
            if (apkFile.exists() && !apkFile.delete()) {
                throw new IOException("无法替换旧安装包");
            }
            if (!tempFile.renameTo(apkFile)) {
                throw new IOException("保存安装包失败");
            }
            tempFile = null;
            sendDownloadProgress("installing", 100, null);
            if (!installApk(apkFile)) {
                sendDownloadProgress("error", 0, "请在系统设置中允许安装未知应用后重试");
            }
        } catch (Exception error) {
            sendDownloadProgress("error", 0, errorMessage(error));
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
            if (tempFile != null && tempFile.exists()) {
                boolean ignored = tempFile.delete();
            }
            synchronized (this) {
                updateDownloading = false;
            }
        }
    }

    private boolean installApk(File apkFile) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getPackageManager().canRequestPackageInstalls()) {
            runOnUiThread(
                    () -> {
                        try {
                            startActivity(
                                    new Intent(
                                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                            Uri.parse("package:" + getPackageName())));
                        } catch (ActivityNotFoundException ignored) {
                            Log.w(TAG, "Cannot open unknown-install-sources settings");
                        }
                    });
            return false;
        }
        Uri apkUri = Uri.parse("content://" + getPackageName() + ".apkprovider/" + apkFile.getName());
        runOnUiThread(
                () -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                        intent.addFlags(
                                Intent.FLAG_ACTIVITY_NEW_TASK
                                        | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        intent.setClipData(ClipData.newRawUri("apk", apkUri));
                        startActivity(intent);
                    } catch (ActivityNotFoundException error) {
                        sendDownloadProgress("error", 0, "未找到 APK 安装程序");
                    }
                });
        return true;
    }

    private static String readStream(InputStream input) throws IOException {
        try (InputStream stream = input;
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = stream.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static JSONObject errorPayload(Throwable error) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("status", "error");
            payload.put("message", errorMessage(error));
        } catch (Exception ignored) {
            Log.w(TAG, "Failed to serialize error payload");
        }
        return payload;
    }

    private static String errorMessage(Throwable error) {
        if (error == null) {
            return "未知错误";
        }
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) {
            return error.getClass().getSimpleName();
        }
        return message.trim();
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            builder.append(String.format(Locale.ROOT, "%02x", value));
        }
        return builder.toString();
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!"https".equals(uri.getScheme()) || !APP_HOST.equals(uri.getHost())) {
                return null;
            }
            String path = uri.getPath();
            if (path == null) {
                return null;
            }
            if (path.startsWith("/www/")) {
                path = path.substring("/www/".length());
            } else if (path.equals("/www")) {
                path = "";
            } else {
                return null;
            }
            if (path.isEmpty() || path.endsWith("/")) {
                path = path + "index.html";
            }
            if (path.contains("..")) {
                return notFound();
            }
            try {
                InputStream stream = getAssets().open("www/" + path);
                String mime = guessMimeType(path);
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-cache");
                String encoding =
                        mime.startsWith("text/")
                                        || mime.contains("javascript")
                                        || mime.contains("json")
                                ? "utf-8"
                                : null;
                return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
            } catch (IOException error) {
                Log.w(TAG, "Asset not found: " + path);
                return notFound();
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if ("https".equals(uri.getScheme()) && APP_HOST.equals(uri.getHost())) {
                return false;
            }
            String scheme = uri.getScheme();
            if ("http".equals(scheme)
                    || "https".equals(scheme)
                    || "mailto".equals(scheme)
                    || "tel".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException error) {
                    Log.w(TAG, "No activity to open url: " + uri);
                }
            }
            return true;
        }
    }

    private class AppChromeClient extends WebChromeClient {
        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            Log.d(
                    TAG,
                    message.message()
                            + " @"
                            + message.lineNumber()
                            + ":"
                            + message.sourceId());
            return true;
        }

        @Override
        public boolean onShowFileChooser(
                WebView view,
                ValueCallback<Uri[]> callback,
                FileChooserParams params) {
            if (fileChooserCallback != null) {
                fileChooserCallback.onReceiveValue(null);
            }
            fileChooserCallback = callback;
            Intent intent;
            try {
                intent = params.createIntent();
            } catch (Exception error) {
                intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
            }
            try {
                startActivityForResult(intent, REQUEST_FILE_CHOOSER);
            } catch (ActivityNotFoundException error) {
                fileChooserCallback = null;
                callback.onReceiveValue(null);
                return false;
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            runOnUiThread(
                    () -> {
                        boolean wantsAudio = false;
                        for (String resource : request.getResources()) {
                            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                                wantsAudio = true;
                                break;
                            }
                        }
                        if (!wantsAudio) {
                            request.deny();
                            return;
                        }
                        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                                == PackageManager.PERMISSION_GRANTED) {
                            request.grant(
                                    new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                            return;
                        }
                        pendingAudioRequest = request;
                        requestPermissions(
                                new String[] {Manifest.permission.RECORD_AUDIO},
                                REQUEST_AUDIO_PERMISSION);
                    });
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse(
                "text/plain",
                "utf-8",
                404,
                "Not Found",
                new HashMap<>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private static String guessMimeType(String path) {
        int dot = path.lastIndexOf('.');
        if (dot < 0) {
            return "application/octet-stream";
        }
        String extension = path.substring(dot + 1).toLowerCase(Locale.ROOT);
        switch (extension) {
            case "html":
            case "htm":
                return "text/html";
            case "js":
            case "mjs":
                return "application/javascript";
            case "css":
                return "text/css";
            case "json":
                return "application/json";
            case "wasm":
                return "application/wasm";
            case "svg":
                return "image/svg+xml";
            case "png":
                return "image/png";
            case "jpg":
            case "jpeg":
                return "image/jpeg";
            case "gif":
                return "image/gif";
            case "webp":
                return "image/webp";
            case "ico":
                return "image/x-icon";
            case "woff":
                return "font/woff";
            case "woff2":
                return "font/woff2";
            case "ttf":
                return "font/ttf";
            case "otf":
                return "font/otf";
            case "txt":
            case "md":
                return "text/plain";
            case "onnx":
                return "application/octet-stream";
            default:
                return "application/octet-stream";
        }
    }
}
