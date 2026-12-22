package app.rescore

import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.CollectionsBookmark
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBarDefaults
import androidx.compose.material3.NavigationRailDefaults
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.ui.Alignment
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.adaptive.layout.AnimatedPane
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffoldRole
import androidx.compose.material3.adaptive.navigation.BackNavigationBehavior
import androidx.compose.material3.adaptive.navigation.NavigableListDetailPaneScaffold
import androidx.compose.material3.adaptive.navigation.ThreePaneScaffoldNavigator
import androidx.compose.material3.adaptive.navigation.rememberListDetailPaneScaffoldNavigator
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuite
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffoldDefaults
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffoldLayout
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.rescore.data.AppSettings
import app.rescore.ui.ConnectionGate
import app.rescore.ui.DiscoverScreen
import app.rescore.ui.DiscoverViewModel
import app.rescore.ui.ForYouScreen
import app.rescore.ui.ForYouViewModel
import app.rescore.ui.LibraryScreen
import app.rescore.ui.LibraryViewModel
import app.rescore.ui.LocalApiUrl
import app.rescore.ui.LocalNotices
import app.rescore.ui.Notices
import app.rescore.ui.Message
import app.rescore.ui.RescoreTheme
import app.rescore.ui.SettingsScreen
import app.rescore.ui.SettingsViewModel
import app.rescore.ui.TitleScreen
import app.rescore.ui.TitleViewModel
import app.rescore.ui.TasteScreen
import app.rescore.ui.belowStatusBar
import app.rescore.ui.isDark
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

private enum class Tab(val label: String, val icon: ImageVector) {
    DISCOVER("Discover", Icons.Rounded.Search),
    FOR_YOU("For you", Icons.Rounded.AutoAwesome),
    LIBRARY("Library", Icons.Rounded.CollectionsBookmark),
}

/** A page that covers the tabs until Back. */
private enum class Page { SETTINGS, TASTE }

/** The bottom bar above the system's own: the smallest comfortable touch target. */
private val BAR_HEIGHT = 48.dp

/** The system's own translucent scrim for three-button navigation, per theme. */
private val LIGHT_SCRIM = Color.argb(0xe6, 0xFF, 0xFF, 0xFF)
private val DARK_SCRIM = Color.argb(0x80, 0x1b, 0x1b, 0x1b)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = (application as RescoreApplication).container
        // While the app is on screen, follow the catalogue so another
        // device's changes arrive at once; a new connection starts over.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                app.repository.connection.collectLatest { connection ->
                    if (connection.configured) app.sync.follow()
                }
            }
        }
        setContent {
            // Null until read from storage, so a connected phone never flashes the connection screen.
            val stored by app.settings.settings.collectAsStateWithLifecycle<AppSettings?>(initialValue = null)
            val settings = stored ?: AppSettings()
            val dark = isDark(settings.themeMode)
            RescoreTheme(settings.themeMode, settings.accentColor) {
                // System bar icons follow the app's theme, not the phone's:
                // the app can be dark while the phone is light.
                val background = MaterialTheme.colorScheme.background.toArgb()
                DisposableEffect(dark, background) {
                    enableEdgeToEdge(
                        statusBarStyle = if (dark) SystemBarStyle.dark(Color.TRANSPARENT)
                        else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
                        navigationBarStyle = if (dark) SystemBarStyle.dark(DARK_SCRIM)
                        else SystemBarStyle.light(LIGHT_SCRIM, DARK_SCRIM),
                    )
                    window.setBackgroundDrawable(ColorDrawable(background))
                    onDispose {}
                }
                CompositionLocalProvider(LocalApiUrl provides settings.apiUrl) {
                    val settingsModel: SettingsViewModel = viewModel { SettingsViewModel(app) }
                    when {
                        stored == null -> {}
                        settings.connection.configured -> RescoreApp(app, settingsModel)
                        else -> ConnectionGate(settingsModel)
                    }
                }
            }
        }
    }
}

/**
 * Bottom bar on phones, rail on wider windows, each an icon per tab. Discover,
 * For you and Library each list titles beside or above the open title, as the
 * window allows;
 * re-tapping the current tab goes back to its list, then to the top of it.
 */
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
private fun RescoreApp(app: AppContainer, settingsModel: SettingsViewModel) {
    val factory = viewModelFactory {
        initializer { DiscoverViewModel(app) }
        initializer { ForYouViewModel(app) }
        initializer { LibraryViewModel(app) }
    }
    // One of each for the activity, so a tab keeps its state while away.
    val discover: DiscoverViewModel = viewModel(factory = factory)
    val forYou: ForYouViewModel = viewModel(factory = factory)
    val library: LibraryViewModel = viewModel(factory = factory)
    val titleFactory = viewModelFactory { initializer { TitleViewModel(app) } }
    val titles = mapOf(
        Tab.DISCOVER to viewModel<TitleViewModel>(key = "title-discover", factory = titleFactory),
        Tab.FOR_YOU to viewModel<TitleViewModel>(key = "title-foryou", factory = titleFactory),
        Tab.LIBRARY to viewModel<TitleViewModel>(key = "title-library", factory = titleFactory),
    )
    val navigators = mapOf(
        Tab.DISCOVER to rememberListDetailPaneScaffoldNavigator<String>(),
        Tab.FOR_YOU to rememberListDetailPaneScaffoldNavigator<String>(),
        Tab.LIBRARY to rememberListDetailPaneScaffoldNavigator<String>(),
    )
    var tab by rememberSaveable { mutableStateOf(Tab.DISCOVER) }
    var page by rememberSaveable { mutableStateOf<Page?>(null) }
    // Bumped when the current tab is tapped again at its list: scroll to top.
    var reselect by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val navigator = navigators.getValue(tab)
    val snackbar = remember { SnackbarHostState() }
    val notices = remember(scope) { Notices(snackbar, scope) }

    // A page, or on a phone an open title, takes the whole screen, bar included.
    val titleAlone = navigator.scaffoldDirective.maxHorizontalPartitions == 1 &&
        navigator.currentDestination?.pane == ListDetailPaneScaffoldRole.Detail
    val layout = if (titleAlone || page != null) NavigationSuiteType.None
    else NavigationSuiteScaffoldDefaults.calculateFromAdaptiveInfo(currentWindowAdaptiveInfoV2())

    fun select(target: Tab) {
        if (target != tab) {
            tab = target
            return
        }
        // Closes the open title even beside the list, where plain back would not.
        val current = navigators.getValue(target)
        val back = BackNavigationBehavior.PopUntilContentChange
        if (current.canNavigateBack(back)) scope.launch { current.navigateBack(back) }
        else reselect++
    }

    // Back from another tab's list returns to Discover before leaving the app.
    BackHandler(enabled = page == null && tab != Tab.DISCOVER && !navigator.canNavigateBack()) { tab = Tab.DISCOVER }

    TabScaffold(layout, tab, ::select) {
        // The bar or rail keeps clear of the edge it sits on, the content of the
        // other sides, and each screen of the status bar, which a title's
        // backdrop runs under.
        val sides = when (layout) {
            NavigationSuiteType.NavigationBar -> WindowInsetsSides.Horizontal
            NavigationSuiteType.None -> WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom
            else -> WindowInsetsSides.End + WindowInsetsSides.Bottom
        }
        val saved = rememberSaveableStateHolder()
        Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(sides))) {
            CompositionLocalProvider(LocalNotices provides notices) {
                val open = page
                if (open != null) {
                    val close = { page = null }
                    BackHandler(onBack = close)
                    when (open) {
                        Page.SETTINGS -> SettingsScreen(settingsModel, close)
                        Page.TASTE -> TasteScreen(forYou, app, close)
                    }
                } else saved.SaveableStateProvider(tab.name) {
                    val openSettings = { page = Page.SETTINGS }
                    TitlePanes(navigator, titles.getValue(tab)) { openTitle ->
                        when (tab) {
                            Tab.DISCOVER -> DiscoverScreen(discover, app, openTitle, openSettings, reselect)
                            Tab.FOR_YOU -> ForYouScreen(forYou, app, openTitle, openSettings, { page = Page.TASTE }, reselect)
                            Tab.LIBRARY -> LibraryScreen(library, openTitle, openSettings, reselect)
                        }
                    }
                }
            }

            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter))
        }
    }
}

/**
 * NavigationSuiteScaffold, but with a bottom bar sized to its icons: Material's
 * is tall enough for labels, which these tabs do not show, and the scaffold
 * offers no way to change it.
 */
@Composable
private fun TabScaffold(
    layout: NavigationSuiteType,
    selected: Tab,
    onSelect: (Tab) -> Unit,
    content: @Composable () -> Unit,
) {
    val bottomInsets = NavigationBarDefaults.windowInsets.only(WindowInsetsSides.Bottom)
    val hasBar = layout == NavigationSuiteType.NavigationBar
    val barHeight = BAR_HEIGHT + bottomInsets.asPaddingValues().calculateBottomPadding()
    Surface(color = MaterialTheme.colorScheme.background) {
        NavigationSuiteScaffoldLayout(
            layoutType = layout,
            navigationSuite = {
                NavigationSuite(
                    layoutType = layout,
                    modifier = if (hasBar) Modifier.height(barHeight) else Modifier,
                ) {
                    Tab.entries.forEach { item ->
                        item(
                            selected = item == selected,
                            onClick = { onSelect(item) },
                            icon = { Icon(item.icon, contentDescription = item.label) },
                        )
                    }
                }
            },
        ) {
            val consumed = when (layout) {
                NavigationSuiteType.NavigationBar -> bottomInsets
                NavigationSuiteType.None -> WindowInsets()
                else -> NavigationRailDefaults.windowInsets.only(WindowInsetsSides.Start)
            }
            Box(Modifier.consumeWindowInsets(consumed)) { content() }
        }
    }
}

/** A tab's title list, with the open title beside it or on top of it. */
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
private fun TitlePanes(
    navigator: ThreePaneScaffoldNavigator<String>,
    title: TitleViewModel,
    list: @Composable (open: (String) -> Unit) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val twoPanes = navigator.scaffoldDirective.maxHorizontalPartitions > 1
    NavigableListDetailPaneScaffold(
        navigator = navigator,
        listPane = {
            AnimatedPane {
                // The scaffold moves focus into the pane it shows. The pane
                // itself takes it, or Discover's search field would, and its
                // keyboard would open on every launch.
                Box(Modifier.fillMaxSize().focusable()) {
                    list { id -> scope.launch { navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, id) } }
                }
            }
        },
        detailPane = {
            AnimatedPane {
                val id = navigator.currentDestination?.contentKey
                if (id == null) Message("Choose a title to see it here.", Modifier.belowStatusBar())
                else {
                    LaunchedEffect(id) { title.show(id) }
                    TitleScreen(title, showBack = !twoPanes, onBack = { scope.launch { navigator.navigateBack() } })
                }
            }
        },
    )
}
