plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.chaquo.python")
}
val personalBuild = providers.gradleProperty("musoPersonal").map { it.toBoolean() }.getOrElse(true)
// The shareable edition is a separate install. Keep ordinary personal builds unchanged.
val starterBuild = providers.gradleProperty("musoStarter").map { it.toBoolean() }
    .orElse(providers.environmentVariable("GITHUB_REF_NAME").map { it.endsWith("-starter") })
    .getOrElse(false)
// The install identity stays separate for updates. Both launchers say Muso.
val appLabel = "Muso"
val prepareCore by tasks.registering(Sync::class) {
    from("../..") { include("app.py", "importer.py", "discovery.py", "backup.py", "recordings.py", "taste.py", "presets.py", "playlist_copy.py") }
    into(layout.buildDirectory.dir("generated/python"))
}
val prepareWeb by tasks.registering(Sync::class) {
    from("../..") {
        include("static/**", "templates/**")
        exclude("**/sound.json", "**/starter.flag")
    }
    if (starterBuild) from("src/starter") { include("starter.flag") }
    from("../../backup.py") { into("transfer"); rename { "Muso-transfer.py" } }
    into(layout.buildDirectory.dir("generated/assets/web"))
}
android {
    namespace = "app.muso.player"
    compileSdk = 35
    defaultConfig {
        applicationId = if (starterBuild) "app.muso.player.starter" else if (personalBuild) "app.muso.player.personal" else "app.muso.player"
        minSdk = 26
        targetSdk = 35
        versionCode = 31
        versionName = "13.4.1"
        manifestPlaceholders["musoAppLabel"] = appLabel
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    // Chaquopy packages Python native components per flavor, including its assets.
    // Ordinary APK splits would leave those emulator components in the phone APK.
    flavorDimensions += "device"
    productFlavors {
        create("phone") {
            dimension = "device"
            ndk { abiFilters += "arm64-v8a" }
        }
        create("emulator") {
            dimension = "device"
            ndk { abiFilters += "x86_64" }
        }
    }
    buildFeatures { buildConfig = true }
    buildTypes.getByName("debug") {
        applicationIdSuffix = if (personalBuild) "" else ".debug"
        versionNameSuffix = if (personalBuild) "" else "-dev"
        manifestPlaceholders["musoAppLabel"] = appLabel
    }
    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/assets"))
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    packaging { jniLibs.useLegacyPackaging = false }
}
chaquopy {
    defaultConfig {
        version = "3.13"
        pip {
            install("Flask==3.1.2")
            install("mutagen==1.47.0")
            install("yt-dlp-ejs==0.8.0")
            // Fixes YouTube's late-November player challenge and no-format failures.
            install("yt-dlp==2026.11.23")
        }
    }
    sourceSets.getByName("main").srcDir(layout.buildDirectory.dir("generated/python"))
}
tasks.configureEach {
    if (name.endsWith("PythonSources")) dependsOn(prepareCore)
    if (name.startsWith("merge") && name.endsWith("Assets")) dependsOn(prepareWeb)
}
tasks.named("preBuild") { dependsOn(prepareCore, prepareWeb) }
dependencies {
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.13.0")
    implementation("androidx.javascriptengine:javascriptengine:1.0.0")
    implementation("androidx.media3:media3-exoplayer:1.6.1")
    implementation("androidx.media3:media3-session:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:rules:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-web:3.6.1")
}
