package app.rescore

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CollectionsBookmark
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import app.rescore.data.AppSettings
import app.rescore.ui.DiscoverScreen
import app.rescore.ui.DiscoverViewModel
import app.rescore.ui.ForYouScreen
import app.rescore.ui.ForYouViewModel
import app.rescore.ui.LibraryScreen
import app.rescore.ui.LibraryViewModel
import app.rescore.ui.LocalApiUrl
import app.rescore.ui.RescoreTheme
import app.rescore.ui.SettingsScreen
import app.rescore.ui.SettingsViewModel
import app.rescore.ui.TitleScreen
import app.rescore.ui.TitleViewModel

private enum class Tab(val route: String, val label: String, val icon: ImageVector) {
    DISCOVER("discover", "Discover", Icons.Filled.Search),
    FOR_YOU("foryou", "For you", Icons.Filled.AutoAwesome),
    LIBRARY("library", "Library", Icons.Filled.CollectionsBookmark),
    SETTINGS("settings", "Settings", Icons.Filled.Settings),
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = (application as RescoreApplication).container
        // While the app is on screen, follow the catalogue so another
        // device's changes arrive at once; a new pairing starts over.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                app.repository.connection.collectLatest { connection ->
                    if (connection.configured) app.sync.follow()
                }
            }
        }
        setContent {
            val settings by app.settings.settings.collectAsStateWithLifecycle(initialValue = AppSettings())
            RescoreTheme(settings.themeMode) {
                CompositionLocalProvider(LocalApiUrl provides settings.apiUrl) {
                    RescoreApp(app)
                }
            }
        }
    }
}

@Composable
private fun RescoreApp(app: AppContainer) {
    val nav = rememberNavController()
    val factory = viewModelFactory {
        initializer { DiscoverViewModel(app) }
        initializer { ForYouViewModel(app) }
        initializer { LibraryViewModel(app) }
        initializer { SettingsViewModel(app) }
    }
    // One of each for the activity, so a tab keeps its state while away.
    val discover: DiscoverViewModel = viewModel(factory = factory)
    val forYou: ForYouViewModel = viewModel(factory = factory)
    val library: LibraryViewModel = viewModel(factory = factory)
    val settingsModel: SettingsViewModel = viewModel(factory = factory)
    val backStack by nav.currentBackStackEntryAsState()
    val route = backStack?.destination?.route
    val openTitle: (String) -> Unit = { id -> nav.navigate("title/$id") }
    val openSettings = { selectTab(nav, Tab.SETTINGS) }

    Scaffold(
        bottomBar = {
            NavigationBar {
                Tab.entries.forEach { tab ->
                    NavigationBarItem(
                        selected = route == tab.route,
                        onClick = { selectTab(nav, tab) },
                        icon = { Icon(tab.icon, contentDescription = null) },
                        label = { Text(tab.label) },
                    )
                }
            }
        },
    ) { padding ->
        NavHost(nav, startDestination = Tab.DISCOVER.route, modifier = Modifier.padding(padding)) {
            composable(Tab.DISCOVER.route) { DiscoverScreen(discover, app, openTitle, openSettings) }
            composable(Tab.FOR_YOU.route) { ForYouScreen(forYou, app, openTitle, openSettings) }
            composable(Tab.LIBRARY.route) { LibraryScreen(library, openTitle, openSettings) }
            composable(Tab.SETTINGS.route) { SettingsScreen(settingsModel) }
            composable("title/{id}", arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
                val id = entry.arguments?.getString("id").orEmpty()
                val model: TitleViewModel = viewModel(
                    viewModelStoreOwner = entry,
                    factory = viewModelFactory { initializer { TitleViewModel(app, id) } },
                )
                TitleScreen(model, onBack = { nav.popBackStack() })
            }
        }
    }
}

private fun selectTab(nav: androidx.navigation.NavHostController, tab: Tab) {
    nav.navigate(tab.route) {
        popUpTo(nav.graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}
