package app.rescore.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import app.rescore.domain.DiscoverFilters
import app.rescore.domain.RankingMode
import app.rescore.domain.SavedSearch
import app.rescore.domain.WatchStatus
import app.rescore.domain.defaultShelfSort
import app.rescore.domain.shelfSorts
import app.rescore.generated.SharedTables
import app.rescore.domain.DEFAULT_ACCENT
import app.rescore.domain.parseAccent
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.Json

enum class ThemeMode(val label: String) { SYSTEM("System"), DARK("Dark"), LIGHT("Light") }

data class AppSettings(
    val apiUrl: String = "",
    val apiKey: String = "",
    val rankingMode: RankingMode = RankingMode.BALANCED,
    val themeMode: ThemeMode = ThemeMode.DARK,
    /** "#RRGGBB"; this phone's own, as the desktop keeps its own. */
    val accentColor: String = DEFAULT_ACCENT,
) {
    val connection: Connection get() = Connection(apiUrl, apiKey)
}

private val Context.dataStore by preferencesDataStore(name = "rescore")

/**
 * Settings on this phone, in app-private storage: the catalogue address,
 * the device key, ranking and theme. Discover's last filters live here too.
 */
class SettingsStore(private val context: Context) {
    private val json = Json { ignoreUnknownKeys = true }
    private object Keys {
        val apiUrl = stringPreferencesKey("api_url")
        val apiKey = stringPreferencesKey("api_key")
        val rankingMode = stringPreferencesKey("ranking_mode")
        val themeMode = stringPreferencesKey("theme_mode")
        val filters = stringPreferencesKey("discover_filters")
        val accentColor = stringPreferencesKey("accent_color")
        val savedSearches = stringPreferencesKey("saved_searches")
        val discoverLayout = stringPreferencesKey("discover_layout")
        val libraryLayout = stringPreferencesKey("library_layout")
        fun shelfSort(status: WatchStatus) = stringPreferencesKey("library_sort_${status.wire}")
    }

    val settings: Flow<AppSettings> = context.dataStore.data.map { prefs ->
        AppSettings(
            apiUrl = prefs[Keys.apiUrl] ?: "",
            apiKey = prefs[Keys.apiKey] ?: "",
            rankingMode = RankingMode.from(prefs[Keys.rankingMode]),
            themeMode = ThemeMode.entries.firstOrNull { it.name == prefs[Keys.themeMode] } ?: ThemeMode.DARK,
            accentColor = prefs[Keys.accentColor]?.let(::parseAccent) ?: DEFAULT_ACCENT,
        )
    }

    val filters: Flow<DiscoverFilters?> = context.dataStore.data.map { prefs ->
        prefs[Keys.filters]?.let { runCatching { json.decodeFromString<DiscoverFilters>(it) }.getOrNull() }
    }

    suspend fun setConnection(url: String, key: String) {
        context.dataStore.edit {
            it[Keys.apiUrl] = url.trim().trimEnd('/')
            it[Keys.apiKey] = key.trim()
        }
    }

    suspend fun setRankingMode(mode: RankingMode) {
        context.dataStore.edit { it[Keys.rankingMode] = mode.wire }
    }

    suspend fun setThemeMode(mode: ThemeMode) {
        context.dataStore.edit { it[Keys.themeMode] = mode.name }
    }

    suspend fun setFilters(filters: DiscoverFilters) {
        context.dataStore.edit { it[Keys.filters] = json.encodeToString(DiscoverFilters.serializer(), filters) }
    }

    suspend fun setAccentColor(hex: String) {
        val accent = parseAccent(hex) ?: return
        context.dataStore.edit { it[Keys.accentColor] = accent }
    }

    /** Discover searches the user starred, newest first. */
    val savedSearches: Flow<List<SavedSearch>> = context.dataStore.data.map { prefs ->
        prefs[Keys.savedSearches]?.let { runCatching { json.decodeFromString<List<SavedSearch>>(it) }.getOrNull() }.orEmpty()
    }

    /** Changes the saved searches in one step, so two quick taps cannot lose one. */
    suspend fun updateSavedSearches(change: (List<SavedSearch>) -> List<SavedSearch>) {
        context.dataStore.edit { prefs ->
            val current = prefs[Keys.savedSearches]
                ?.let { runCatching { json.decodeFromString<List<SavedSearch>>(it) }.getOrNull() }.orEmpty()
            prefs[Keys.savedSearches] = json.encodeToString(ListSerializer(SavedSearch.serializer()), change(current))
        }
    }

    /** Discover as a poster grid rather than a list. */
    val discoverGrid: Flow<Boolean> = context.dataStore.data.map { it[Keys.discoverLayout] == "grid" }

    suspend fun setDiscoverGrid(grid: Boolean) {
        context.dataStore.edit { it[Keys.discoverLayout] = if (grid) "grid" else "list" }
    }

    /** Each Library shelf's order: one of its own sorts, or its default until chosen. */
    fun shelfSort(status: WatchStatus): Flow<String> = context.dataStore.data.map { prefs ->
        prefs[Keys.shelfSort(status)]?.takeIf { sort -> shelfSorts(status).any { it.value == sort } } ?: defaultShelfSort(status)
    }

    suspend fun setShelfSort(status: WatchStatus, sort: String) {
        context.dataStore.edit { it[Keys.shelfSort(status)] = sort }
    }

    /** Library as a poster grid rather than a list. */
    val libraryGrid: Flow<Boolean> = context.dataStore.data.map { it[Keys.libraryLayout] == "grid" }

    suspend fun setLibraryGrid(grid: Boolean) {
        context.dataStore.edit { it[Keys.libraryLayout] = if (grid) "grid" else "list" }
    }
}

/** What a desktop pairing code holds: rescore://pair?url=…&key=… */
fun parsePairingUri(text: String): Connection? {
    val uri = runCatching { java.net.URI(text.trim()) }.getOrNull() ?: return null
    if (uri.scheme != "rescore" || uri.host != "pair") return null
    val query = uri.rawQuery ?: return null
    val values = query.split('&').mapNotNull { part ->
        val index = part.indexOf('=')
        if (index <= 0) null
        else java.net.URLDecoder.decode(part.substring(0, index), "UTF-8") to
            java.net.URLDecoder.decode(part.substring(index + 1), "UTF-8")
    }.toMap()
    val url = values["url"]?.trim().orEmpty()
    val key = values["key"]?.trim().orEmpty()
    if (url.isEmpty() || key.isEmpty()) return null
    return Connection(url, key).takeIf { it.configured }
}

/**
 * Whether a plain-HTTP address leaves the local network, where the key
 * would travel readable. Private ranges and Tailscale (100.64/10) stay local.
 */
fun cleartextLeavesLan(url: String): Boolean {
    val parsed = Connection(url, "x").baseUrl ?: return false
    if (parsed.isHttps) return false
    val host = parsed.host
    if (host == "localhost" || host.endsWith(".local") || host.endsWith(".ts.net")) return false
    val octets = host.split('.').mapNotNull { it.toIntOrNull() }
    if (octets.size != 4) return true
    val (a, b) = octets[0] to octets[1]
    return !(a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b in 16..31) ||
        (a == 100 && b in 64..127) || (a == 169 && b == 254))
}
