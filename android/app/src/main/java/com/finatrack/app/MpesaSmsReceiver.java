package com.finatrack.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.util.Log;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

public class MpesaSmsReceiver extends BroadcastReceiver {
    private static final String TAG = "FinatrackMpesa";
    private static final String PREFS_NAME = "FinatrackConfig";
    private static final String KEY_WEBHOOK_URL = "webhook_url";
    private static final String KEY_WEBHOOK_TOKEN = "webhook_token";
    private static final String DEFAULT_WEBHOOK_URL = "https://finatrack.app/api/mpesa/webhook";

    private static final Set<String> TRUSTED_SENDERS = new HashSet<>(Arrays.asList(
            "MPESA", "M-PESA", "SAFARICOM", "EQUITY", "KCB", "CO-OP", "COOPBANK", "NCBA", "ABSA", "STANBIC", "IMBANK"
    ));

    private boolean isTrustedSender(String sender) {
        if (sender == null) return false;
        String normalized = sender.trim().toUpperCase(Locale.US);
        if (TRUSTED_SENDERS.contains(normalized)) return true;
        for (String allowed : TRUSTED_SENDERS) {
            if (normalized.contains(allowed)) return true;
        }
        return false;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) {
            return;
        }

        SmsMessage[] messages = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (messages == null || messages.length == 0) {
            return;
        }

        StringBuilder fullBody = new StringBuilder();
        String sender = messages[0].getDisplayOriginatingAddress();
        if (!isTrustedSender(sender)) {
            return;
        }

        for (SmsMessage msg : messages) {
            if (msg != null && msg.getMessageBody() != null) {
                fullBody.append(msg.getMessageBody());
            }
        }

        String smsText = fullBody.toString();
        String upper = smsText.toUpperCase(Locale.US);
        if (upper.contains("CONFIRMED") && upper.contains("KSH")) {
            Log.d(TAG, "Trusted transaction SMS detected; forwarding over HTTPS.");
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String targetUrl = prefs.getString(KEY_WEBHOOK_URL, DEFAULT_WEBHOOK_URL);
            String webhookToken = prefs.getString(KEY_WEBHOOK_TOKEN, "");
            forwardToWebhook(targetUrl, webhookToken, smsText, sender);
        }
    }

    private void forwardToWebhook(final String targetUrl, final String webhookToken, final String smsText, final String sender) {
        if (targetUrl == null || !targetUrl.trim().toLowerCase(Locale.US).startsWith("https://")) {
            Log.w(TAG, "Blocked webhook dispatch: HTTPS URL is required.");
            return;
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(targetUrl.trim());
                    if (!"https".equalsIgnoreCase(url.getProtocol())) {
                        Log.w(TAG, "Blocked non-HTTPS webhook protocol.");
                        return;
                    }
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                    conn.setRequestProperty("Accept", "application/json");
                    if (webhookToken != null && !webhookToken.trim().isEmpty()) {
                        conn.setRequestProperty("X-Finatrack-Webhook-Token", webhookToken.trim());
                    }
                    conn.setDoOutput(true);
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(5000);

                    JSONObject payload = new JSONObject();
                    payload.put("sms", smsText);
                    payload.put("sender", sender);
                    byte[] input = payload.toString().getBytes(StandardCharsets.UTF_8);

                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(input, 0, input.length);
                    }

                    int code = conn.getResponseCode();
                    Log.d(TAG, "Webhook responded with HTTP code: " + code);
                } catch (Exception e) {
                    Log.e(TAG, "Failed to dispatch SMS webhook safely.");
                } finally {
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
            }
        }).start();
    }
}
