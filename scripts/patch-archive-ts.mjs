import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const before = "  val mediaSourceFactory = buildMediaSourceFactory(context, dataSourceFactory)";
const previousAfter = "  // Arkiv-TS er sammenfoejede optagelser: PCR i filens ende kan ikke bruges\n  // som en paalidelig varighed/byte-seek-map. Laes sekventielt; bevar HTTP-\n  // genoptagelse ved netfejl, men skjul fil-laengden for TS-extractoren.\n  val path = videoSource.uri?.path.orEmpty()\n  val archiveTs = path.endsWith(\"/timeshift.php\") ||\n    (path.contains(\"/timeshift/\") && !path.endsWith(\".m3u8\"))\n  val sequentialFactory = if (archiveTs) {\n    DataSource.Factory {\n      val upstream = dataSourceFactory.createDataSource()\n      object : DataSource by upstream {\n        override fun open(dataSpec: androidx.media3.datasource.DataSpec): Long {\n          upstream.open(dataSpec)\n          return androidx.media3.common.C.LENGTH_UNSET.toLong()\n        }\n      }\n    }\n  } else dataSourceFactory\n  val mediaSourceFactory = buildMediaSourceFactory(context, sequentialFactory)";
const v419After = previousAfter.replace(
  '  val mediaSourceFactory = buildMediaSourceFactory(context, sequentialFactory)',
  `  // Et arkiv har et fast minut-vindue. Spoel i sample-koeerne, og hvis
  // overlap ikke er indlaest endnu, genlaes fra byte 0 og kasser samples
  // indtil maal-tiden. Brug aldrig PCR-baserede byte-positioner.
  val mediaSourceFactory = if (archiveTs) {
    val defaults = androidx.media3.extractor.DefaultExtractorsFactory()
    fun wrap(extractors: Array<androidx.media3.extractor.Extractor>) = extractors.map { extractor ->
      if (extractor.underlyingImplementation !is androidx.media3.extractor.ts.TsExtractor) extractor
      else object : androidx.media3.extractor.Extractor by extractor {
        override fun init(output: androidx.media3.extractor.ExtractorOutput) {
          extractor.init(object : androidx.media3.extractor.ExtractorOutput by output {
            override fun seekMap(seekMap: androidx.media3.extractor.SeekMap) {
              output.seekMap(object : androidx.media3.extractor.SeekMap {
                override fun isSeekable() = true
                override fun getDurationUs() = seekMap.durationUs
                override fun getSeekPoints(timeUs: Long) = androidx.media3.extractor.SeekMap.SeekPoints(
                  androidx.media3.extractor.SeekPoint.START
                )
              })
            }
          })
        }
        override fun seek(position: Long, timeUs: Long) {
          // Byte 0 indeholder stadig begyndelsen, og maa ikke omdoebes til
          // maal-tiden af TsExtractor's timestampAdjuster ved genlaesning.
          extractor.seek(position, if (position == 0L) 0L else timeUs)
        }
      }
    }.toTypedArray()
    val extractors = object : androidx.media3.extractor.ExtractorsFactory by defaults {
      override fun createExtractors() = wrap(defaults.createExtractors())
      override fun createExtractors(uri: android.net.Uri, headers: Map<String, List<String>>) =
        wrap(defaults.createExtractors(uri, headers))
    }
    DefaultMediaSourceFactory(context, extractors).setDataSourceFactory(sequentialFactory)
  } else buildMediaSourceFactory(context, sequentialFactory)`
);
// v424: oplys den bestilte laengde som varighed. Uden den (og med skjult
// Content-Length) regnede Media3 stykket for en live-stroem: ingen spoling i
// bufferen, hvert overlap genlaest fra byte 0 med en ekstra forbindelse, og
// en netfejl satte stykket tilbage til 0 i stilhed.
const v424After = v419After
  .replace(
    `  val sequentialFactory = if (archiveTs) {`,
    `  // Bestilte minutter fra adressen: duration= (php) eller /timeshift/u/p/<min>/ (path).
  val archiveDurationUs = videoSource.uri?.let { uri ->
    val minutes = uri.getQueryParameter("duration")?.toLongOrNull()
      ?: uri.pathSegments.let { segments ->
        val index = segments.indexOf("timeshift")
        if (index >= 0 && index + 3 < segments.size) segments[index + 3].toLongOrNull() else null
      }
    minutes?.takeIf { it > 0 }?.let { (it * 60L + 5L) * 1_000_000L }
  } ?: androidx.media3.common.C.TIME_UNSET
  val sequentialFactory = if (archiveTs) {`,
  )
  .replace(
    `                override fun getDurationUs() = seekMap.durationUs`,
    `                override fun getDurationUs() = if (archiveDurationUs == androidx.media3.common.C.TIME_UNSET) seekMap.durationUs else archiveDurationUs`,
  );
// v426: den bestilte laengde er kun et opstartsestimat. Ved rigtig EOF
// erstattes det af sidste sample, ellers kan Media3 aldrig melde STATE_ENDED
// for et afkortet svar (fx 1039 s leveret af 2705 s oplyst i v425-loggen).
const v426After = v424After
  .replace(
    `      else object : androidx.media3.extractor.Extractor by extractor {
        override fun init(output: androidx.media3.extractor.ExtractorOutput) {
          extractor.init(object : androidx.media3.extractor.ExtractorOutput by output {`,
    `      else object : androidx.media3.extractor.Extractor by extractor {
        private var finalDurationUs = androidx.media3.common.C.TIME_UNSET
        private var largestSampleTimeUs = Long.MIN_VALUE
        private var finalOutput: androidx.media3.extractor.ExtractorOutput? = null
        private var latestSeekMap: androidx.media3.extractor.SeekMap? = null
        override fun init(output: androidx.media3.extractor.ExtractorOutput) {
          finalOutput = output
          extractor.init(object : androidx.media3.extractor.ExtractorOutput by output {
            override fun track(id: Int, type: Int): androidx.media3.extractor.TrackOutput {
              val track = output.track(id, type)
              if (type != androidx.media3.common.C.TRACK_TYPE_AUDIO && type != androidx.media3.common.C.TRACK_TYPE_VIDEO) return track
              return object : androidx.media3.extractor.TrackOutput by track {
                override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: androidx.media3.extractor.TrackOutput.CryptoData?) {
                  if (timeUs >= 0L) largestSampleTimeUs = maxOf(largestSampleTimeUs, timeUs)
                  track.sampleMetadata(timeUs, flags, size, offset, cryptoData)
                }
              }
            }`,
  )
  .replace(
    `              output.seekMap(object : androidx.media3.extractor.SeekMap {`,
    `              val mapped = object : androidx.media3.extractor.SeekMap {`,
  )
  .replace(
    `                override fun getDurationUs() = if (archiveDurationUs == androidx.media3.common.C.TIME_UNSET) seekMap.durationUs else archiveDurationUs`,
    `                override fun getDurationUs() = if (finalDurationUs != androidx.media3.common.C.TIME_UNSET) finalDurationUs
                  else if (archiveDurationUs == androidx.media3.common.C.TIME_UNSET) seekMap.durationUs else archiveDurationUs`,
  )
  .replace(
    `                )
              })
            }`,
    `                )
              }
              latestSeekMap = mapped
              output.seekMap(mapped)
            }`,
  )
  .replace(
    `        override fun seek(position: Long, timeUs: Long) {`,
    `        override fun read(input: androidx.media3.extractor.ExtractorInput, seekPosition: androidx.media3.extractor.PositionHolder): Int {
          val result = extractor.read(input, seekPosition)
          if (result == androidx.media3.extractor.Extractor.RESULT_END_OF_INPUT && finalDurationUs == androidx.media3.common.C.TIME_UNSET) {
            finalDurationUs = if (largestSampleTimeUs == Long.MIN_VALUE) 0L else largestSampleTimeUs + 10_000L
            latestSeekMap?.let { finalOutput?.seekMap(it) }
          }
          return result
        }
        override fun seek(position: Long, timeUs: Long) {`,
  );
// v439: live-TS efter et udfald. Panelet sender ved hver ny forbindelse sit
// forbuffer (op til et minut) igen; var kanalens signal vaek, havde boksen
// allerede vist det hele, og det samme minut kom igen ved hver genforbindelse.
// NorstreamLiveSeen (scripts/native-live) kasserer efter PTS det der allerede
// blev lagt i koeen. Appen markerer en genforbindelse med fragmentet
// #norstream-resume; et fragment er aldrig en del af HTTP-forespoergslen.
const after = v426After
  .replace(
    `  val mediaSourceFactory = if (archiveTs) {`,
    `  NorstreamLiveSeen.sourceChanged()
  val liveTs = !archiveTs && videoSource.uri?.scheme?.startsWith("http") == true && !path.endsWith(".m3u8")
  val mediaSourceFactory = if (archiveTs) {`,
  )
  .replace(
    `    DefaultMediaSourceFactory(context, extractors).setDataSourceFactory(sequentialFactory)
  } else buildMediaSourceFactory(context, sequentialFactory)`,
    `    DefaultMediaSourceFactory(context, extractors).setDataSourceFactory(sequentialFactory)
  } else if (liveTs) {
    val defaults = androidx.media3.extractor.DefaultExtractorsFactory()
    val liveKey = videoSource.uri?.buildUpon()?.fragment(null)?.build()?.toString().orEmpty()
    val liveResume = videoSource.uri?.fragment == "norstream-resume"
    fun wrapLive(extractors: Array<androidx.media3.extractor.Extractor>) = extractors.map { extractor ->
      val ts = extractor.underlyingImplementation as? androidx.media3.extractor.ts.TsExtractor
      // Tidsjusteringen er privat i TsExtractor. Uden den roeres stroemmen ikke.
      val adjuster = ts?.let {
        try {
          (androidx.media3.extractor.ts.TsExtractor::class.java.getDeclaredField("timestampAdjusters")
            .apply { isAccessible = true }.get(it) as? List<*>)?.firstOrNull() as? androidx.media3.common.util.TimestampAdjuster
        } catch (e: Exception) { null }
      }
      if (adjuster == null) extractor
      else object : androidx.media3.extractor.Extractor by extractor {
        private val seen = NorstreamLiveSeen.open(liveKey, liveResume)
        // Kun en egentlig live-stroem (ingen laengde, ingen spoling). En .ts-film
        // spoler til start med seek(0) og maa aldrig "springe over".
        private var liveStream = false
        override fun init(output: androidx.media3.extractor.ExtractorOutput) {
          extractor.init(object : androidx.media3.extractor.ExtractorOutput by output {
            override fun seekMap(seekMap: androidx.media3.extractor.SeekMap) {
              liveStream = !seekMap.isSeekable && seekMap.durationUs == androidx.media3.common.C.TIME_UNSET
              output.seekMap(seekMap)
            }
            override fun track(id: Int, type: Int): androidx.media3.extractor.TrackOutput {
              val track = output.track(id, type)
              val av = type == androidx.media3.common.C.TRACK_TYPE_AUDIO || type == androidx.media3.common.C.TRACK_TYPE_VIDEO
              val video = type == androidx.media3.common.C.TRACK_TYPE_VIDEO
              return object : androidx.media3.extractor.TrackOutput by track {
                override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: androidx.media3.extractor.TrackOutput.CryptoData?) {
                  // En kasseret sample efterlader kun sine bytes uden metadata,
                  // ligesom SampleQueue selv goer mens den venter paa et noeglebillede.
                  val offsetUs = adjuster.timestampOffsetUs
                  if (!liveStream || offsetUs == androidx.media3.common.C.TIME_UNSET) {
                    track.sampleMetadata(timeUs, flags, size, offset, cryptoData)
                    return
                  }
                  val pts = androidx.media3.common.util.TimestampAdjuster.usToNonWrappedPts(timeUs - offsetUs)
                  if (av && !seen.keep(video, pts, (flags and androidx.media3.common.C.BUFFER_FLAG_KEY_FRAME) != 0, System.currentTimeMillis())) return
                  // Efter et spring starter det nye indhold ved 0 for alle spor;
                  // undertekster fra det allerede viste minut kasseres.
                  val presentationUs = seen.presentationUs(timeUs, pts)
                  if (seen.shifted() && presentationUs < 0L) return
                  track.sampleMetadata(presentationUs, flags, size, offset, cryptoData)
                }
              }
            }
          })
        }
        override fun seek(position: Long, timeUs: Long) {
          if (position == 0L && liveStream) seen.restart()
          extractor.seek(position, timeUs)
        }
      }
    }.toTypedArray()
    val extractors = object : androidx.media3.extractor.ExtractorsFactory by defaults {
      override fun createExtractors() = wrapLive(defaults.createExtractors())
      override fun createExtractors(uri: android.net.Uri, headers: Map<String, List<String>>) =
        wrapLive(defaults.createExtractors(uri, headers))
    }
    DefaultMediaSourceFactory(context, extractors).setDataSourceFactory(sequentialFactory)
  } else buildMediaSourceFactory(context, sequentialFactory)`,
  );
const hash = '8ffd704064677f8862f093b43a14c20584c6235b9602384979a0e5498cb943ee';
export function patchArchiveTs(source) {
  const digest = text => createHash('sha256').update(text).digest('hex');
  if (digest(source) === hash && source.split(before).length === 2) return source.replace(before, after);
  const original = source.replace(after, before).replace(v426After, before).replace(v424After, before).replace(v419After, before).replace(previousAfter, before);
  if (digest(original) === hash) return patchArchiveTs(original);
  throw new Error('Ukendt expo-video DataSourceUtils.kt: kontroller arkiv-patch foer build');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = new URL('../node_modules/expo-video/android/src/main/java/expo/modules/video/utils/DataSourceUtils.kt', import.meta.url);
  await writeFile(path, patchArchiveTs(await readFile(path, 'utf8')));
  console.log('Expo-video: sekventiel arkiv-TS med reel EOF-varighed og uden PCR-byte-seek klargjort');
}
