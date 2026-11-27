package app.rescore

import android.app.Application
import android.content.Context
import app.rescore.data.Connection
import app.rescore.data.Repository
import app.rescore.data.SettingsStore
import app.rescore.domain.SharedData
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.Interceptor
import okhttp3.OkHttpClient

/** Everything the screens share, built once per process. */
class AppContainer(context: Context) {
    val settings = SettingsStore(context)
    val shared: SharedData = SharedData.parse(
        context.assets.open("rescore-shared.json").bufferedReader().use { it.readText() },
    )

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
    val http: OkHttpClient = OkHttpClient.Builder().addInterceptor(deviceKey).build()
    val repository = Repository(http, shared)
    val scope = CoroutineScope(SupervisorJob())

    init {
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
