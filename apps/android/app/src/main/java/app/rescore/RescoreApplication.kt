package app.rescore

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import app.rescore.data.Connection
import app.rescore.data.Repository
import app.rescore.data.RequestLog
import app.rescore.data.SettingsStore
import app.rescore.domain.SharedData
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import app.rescore.sync.SyncEngine
import app.rescore.sync.preference
import app.rescore.domain.RankingMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import app.rescore.sync.SyncFile
import app.rescore.sync.SyncWorker
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.Interceptor
import okhttp3.Cache
import okhttp3.OkHttpClient
import java.io.File

private fun networkName(context: Context): String {
    val manager = context.getSystemService(ConnectivityManager::class.java)
    val network = manager.getNetworkCapabilities(manager.activeNetwork) ?: return "offline"
    return when {
        network.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
        network.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
        network.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
        else -> "other network"
    }
}

/** Everything the screens share, built once per process. */
class AppContainer(context: Context) {
    val settings = SettingsStore(context)
    val shared: SharedData = SharedData.generated()

    @Volatile
    private var connection = Connection("", "")

    /** Posters load through the catalogue, so they carry the device key too. */
    private val deviceKey = Interceptor { chain ->
        val request = chain.request()
        val base = connection.baseUrl
        if (base != null && request.url.host == base.host && request.url.port == base.port && connection.key.isNotBlank())
            chain.proceed(request.newBuilder().header("Authorization", "Bearer ${connection.key}").build())
        else chain.proceed(request)
    }
    val scope = CoroutineScope(SupervisorJob())
    val requestLog = RequestLog(File(context.filesDir, "requests.log"), scope, network = { networkName(context) })
    val http: OkHttpClient = OkHttpClient.Builder().addInterceptor(deviceKey).eventListenerFactory(requestLog).build()
    private val syncFile = SyncFile(context)

    /** The phone's copy of the library and its queue of edits. */
    val sync: SyncEngine = SyncEngine(
        initial = syncFile.read(),
        scope = scope,
        api = { repository.syncClient() },
        save = syncFile::write,
        retryLater = { SyncWorker.schedule(context) },
    )
    /**
     * The ranking mode both apps share: the catalogue's choice or one made
     * here, else this phone's own setting from before preferences synced.
     */
    val rankingMode: Flow<RankingMode> = combine(settings.settings, sync.state) { local, state ->
        state.preference("rankingMode")?.let { wire -> RankingMode.entries.firstOrNull { it.wire == wire } }
            ?: local.rankingMode
    }.distinctUntilChanged()

    suspend fun chooseRankingMode(mode: RankingMode) {
        settings.setRankingMode(mode)
        sync.setPreference("rankingMode", mode.wire)
    }

    val repository: Repository = Repository(
        http,
        Cache(File(context.cacheDir, "title-pool"), 32L * 1024 * 1024),
        shared,
        sync,
        { settings.settings.first().connection },
        scope,
        requestLog::note,
    )

    init {
        requestLog.note("Rescore started")
        scope.launch {
            settings.settings.map { it.connection }.distinctUntilChanged().collect {
                connection = it
                repository.connect(it)
            }
        }
    }

    fun imageLoader(context: PlatformContext): ImageLoader = ImageLoader.Builder(context)
        .components { add(OkHttpNetworkFetcherFactory(callFactory = { http })) }
        .build()
}

class RescoreApplication : Application(), SingletonImageLoader.Factory {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader = container.imageLoader(context)
}
