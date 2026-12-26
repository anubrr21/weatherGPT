package in.weathergpt.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class WidgetJob extends JobService {

    private static final int SOON = 7101;
    private static final int HOURLY = 7102;
    private static final long HOUR = 60 * 60 * 1000L;
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();

    static void refreshSoon(Context context) {
        if (WeatherWidget.ids(context).length == 0) return;
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        ComponentName job = new ComponentName(context, WidgetJob.class);
        scheduler.schedule(new JobInfo.Builder(SOON, job).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(1).setOverrideDeadline(20000).build());
        for (JobInfo pending : scheduler.getAllPendingJobs()) if (pending.getId() == HOURLY) return;
        scheduler.schedule(new JobInfo.Builder(HOURLY, job).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(HOUR).build());
    }

    static void cancel(Context context) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        scheduler.cancel(SOON);
        scheduler.cancel(HOURLY);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        Context app = getApplicationContext();
        WORK.execute(() -> {
            boolean retry = !refresh(app) && params.getJobId() == SOON;
            WeatherWidget.renderAll(app);
            jobFinished(params, retry);
        });
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return params.getJobId() == SOON;
    }

    static boolean refresh(Context context) {
        SharedPreferences store = WidgetStore.open(context);
        String at = store.getString("at", "");
        String api = store.getString("api", "");
        String[] point = at.split(",");
        if (point.length != 2 || api.isEmpty()) return true;
        String query = "?lat=" + point[0] + "&lon=" + point[1];
        JSONObject weather = null;
        String warning = null;
        try {
            weather = new JSONObject(read(api + "/api/weather" + query));
        } catch (IOException | JSONException e) {
            Log.w("WeatherWidget", "weather not refreshed: " + e.getClass().getSimpleName());
        }
        try {
            warning = warningFrom(new JSONObject(read(api + "/api/alerts" + query)));
        } catch (IOException | JSONException e) {
            Log.w("WeatherWidget", "warnings not refreshed: " + e.getClass().getSimpleName());
        }
        WidgetStore.setWeather(context, at, weather, warning);
        return weather != null;
    }

    static String warningFrom(JSONObject bundle) throws JSONException {
        JSONArray official = bundle.optJSONArray("official");
        JSONObject found = new JSONObject();
        int count = 0;
        for (int i = 0; official != null && i < official.length(); i++) {
            JSONObject alert = official.getJSONObject(i);
            if (!"district".equals(alert.optString("match"))) continue;
            if (count++ == 0) found.put("event", alert.isNull("event") ? "" : alert.optString("event"));
            String expires = alert.isNull("expires") ? "" : alert.optString("expires");
            try {
                found.put("until", Math.max(found.optLong("until"), new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.ROOT).parse(expires).getTime()));
            } catch (ParseException e) {
                found.put("until", Math.max(found.optLong("until"), System.currentTimeMillis() + 3 * HOUR));
            }
        }
        found.put("count", count);
        return found.toString();
    }

    private static String read(String address) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(20000);
        try {
            if (connection.getResponseCode() != 200) throw new IOException("status " + connection.getResponseCode());
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] chunk = new byte[8192];
                for (int n = in.read(chunk); n > 0; n = in.read(chunk)) out.write(chunk, 0, n);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally {
            connection.disconnect();
        }
    }
}
