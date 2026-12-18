package app.rescore.sync

import android.content.Context
import android.util.AtomicFile
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.rescore.RescoreApplication
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import java.io.File
import java.util.concurrent.TimeUnit

private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }

/**
 * The sync state in one file, replaced whole and atomically, so a crash
 * mid-write leaves the previous state. An unreadable file starts over: the
 * next sync fetches the whole library again.
 */
class SyncFile(context: Context) {
    private val file = AtomicFile(File(context.filesDir, "library-sync.json"))

    fun read(): SyncState = runCatching {
        json.decodeFromString(SyncState.serializer(), file.readFully().decodeToString())
    }.getOrElse { SyncState() }

    suspend fun write(state: SyncState) = withContext(Dispatchers.IO) {
        val out = file.startWrite()
        try {
            out.write(json.encodeToString(SyncState.serializer(), state).encodeToByteArray())
            file.finishWrite(out)
        } catch (error: Exception) {
            file.failWrite(out)
            throw error
        }
    }
}

/** Sends queued edits once a network is available, even with the app closed. */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val engine = (applicationContext as RescoreApplication).container.sync
        return if (engine.sync() || engine.state.value.queue.isEmpty()) Result.success() else Result.retry()
    }

    companion object {
        private const val NAME = "library-sync"

        fun schedule(context: Context) {
            val request = OneTimeWorkRequestBuilder<SyncWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                // Linear, so edits queued during a long outage are sent within
                // minutes of the catalogue answering, not hours.
                .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.KEEP, request)
        }
    }
}
