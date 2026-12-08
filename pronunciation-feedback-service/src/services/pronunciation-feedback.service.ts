import { logVerifiedLearningActivity } from "../../../shared/achievements/verifiedActivity";
import fsPromises from "fs/promises";
import { decode } from "node-wav";
import Ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import path from "path";
import * as tf from "@tensorflow/tfjs-node";
import { WaveFile } from "wavefile";
import { OpenAI } from "openai";
import fs from "fs";
import levenshtein from "js-levenshtein";
import { SequenceMatcher } from "difflib";
import { ChartJSNodeCanvas } from "chartjs-node-canvas";
import { writeFile } from "fs/promises";
import { v2 as cloudinary } from "cloudinary";
import axios from "axios";
import { errorUtilities, responseUtilities } from "../../../shared/utilities";
import referenePronunciationRepositories from "../repositories/reference-pronunciation.repository";
import { v4 } from "uuid";
import userPronunciationRepositories from "../repositories/user-pronunciation.repository";
import { StatusCodes } from "../../../shared/statusCodes/statusCodes.responses";
import UserPronunciation from "../../../shared/entities/pronunciation-feedback-service-entities/userPronunciation/user-pronunciation";
import config from "../../../config/config";
import { transcriptScore } from "./transcription-scoring";
import { compareAcousticTones, compareRecoveredAcousticTones } from "./acoustic-tone-scoring";
import { analyzeYorubaTones } from "./yoruba-tone-analysis";
import { buildParaPitchFeedback, isolateActiveSpeech } from "./para-pitch-feedback";
import { buildParaScoringDiagnostics, type ParaScorePath } from "./para-scoring-diagnostics";
import { decideParaAsrEvidence } from "./para-asr-evidence-gating";

Ffmpeg.setFfmpegPath(ffmpegPath as string);

const sampleRate = 16000;
const openai = new OpenAI({
  apiKey: config.OPENAI_API_KEY,
});

cloudinary.config({
  cloud_name: config.CLOUDINARY_CLOUD_NAME!,
  api_key: config.CLOUDINARY_API_KEY!,
  api_secret: config.CLOUDINARY_API_SECRET!,
  secure: true,
});

// Helper function to log memory usage
const logMemoryUsage = (label: string) => {
  const used = process.memoryUsage();
  console.log(`${label} - Memory usage:`, {
    rss: `${Math.round(used.rss / 1024 / 1024)} MB`,
    heapTotal: `${Math.round(used.heapTotal / 1024 / 1024)} MB`,
    heapUsed: `${Math.round(used.heapUsed / 1024 / 1024)} MB`,
  });
};

// Helper to safely dispose of tensors
const safeTensorDispose = (tensor: tf.Tensor | null) => {
  if (tensor && !tensor.isDisposed) {
    tensor.dispose();
  }
};

// New lightweight embedding function using OpenAI API
const getTextEmbedding = async (text: string): Promise<any> => {
  try {
    const response = (await openai.embeddings.create({
      model: "text-embedding-3-small", // Most cost-effective option
      input: text.toLowerCase().trim(), // Normalize text
      encoding_format: "float",
    })) as any;

    return response.data[0].embedding;
  } catch (error: any) {
    throw errorUtilities.createError(
      `Error getting text embedding: ${error.message}`,
      500,
    );
  }
};

// Helper function for cosine similarity
const calculateCosineSimilarity = (
  vecA: number[] | any,
  vecB: number[] | any[],
): number => {
  const dotProduct = vecA.reduce((sum, a, i) => sum + a * vecB[i], 0);
  const normA = Math.sqrt(vecA.reduce((sum, a) => sum + a * a, 0));
  const normB = Math.sqrt(vecB.reduce((sum, b) => sum + b * b, 0));
  return normA > 0 && normB > 0 ? Math.max(-1, Math.min(1, dotProduct / (normA * normB))) : 0;
};

// Enhanced text similarity function using embeddings
const getEnhancedTextSimilarity = async (
  userTranscription: string,
  masterTranscription: string,
): Promise<{
  embeddingSimilarity: number;
  textSimilarity: number;
  combinedSimilarity: number;
}> => {
  // Keep existing text similarity calculation
  const matcher = new SequenceMatcher(
    null,
    userTranscription,
    masterTranscription,
  );
  const seqSim = matcher.ratio();

  const levDist = levenshtein(userTranscription, masterTranscription);
  const maxLen = Math.max(
    userTranscription.length,
    masterTranscription.length,
    1,
  );
  const levSim = 1 - levDist / maxLen;

  const textSimilarity = Math.max(0, Math.min(1, Math.min(seqSim, levSim)));

  // Preserve the existing 70/30 score when embeddings succeed. If the
  // external embedding service fails, return a transparent text-only estimate
  // instead of losing both the score and waveform graph entirely.
  let embeddingSimilarity = textSimilarity;
  try {
    const [userEmbedding, masterEmbedding] = await Promise.all([
      getTextEmbedding(userTranscription),
      getTextEmbedding(masterTranscription),
    ]);
    embeddingSimilarity = calculateCosineSimilarity(userEmbedding, masterEmbedding);
  } catch (error) {
    console.warn("Pàrà legacy embedding unavailable; using transcript similarity fallback", error);
  }

  // This legacy score measures text meaning, NOT acoustic pronunciation or Yorùbá tones.
  const combinedSimilarity = Math.max(0, Math.min(1, embeddingSimilarity * 0.7 + textSimilarity * 0.3));

  return {
    embeddingSimilarity,
    textSimilarity,
    combinedSimilarity,
  };
};

// Helper function to clean up files
const cleanupFiles = async (filePaths: string[]) => {
  const cleanupPromises = filePaths.map(async (filePath) => {
    try {
      await fsPromises.unlink(filePath);
    } catch (error) {
      // Ignore errors if file doesn't exist
      // console.warn(`Could not delete file ${filePath}:`, error);
    }
  });

  await Promise.allSettled(cleanupPromises);
};

const comparePronounciation = errorUtilities.withServiceErrorHandling(
  async ({
    referencePronunciationId,
    file,
    userId,
    voice,
    isInLesson = false,
    isInLessonUrl,
    isInLessonAudioId,
  }: {
    userId: string;
    referencePronunciationId: string;
    file: any;
    voice?: string;
    isInLesson?: boolean;
    isInLessonUrl?: string;
    isInLessonAudioId: string;
  }) => {
    logMemoryUsage("Start of comparePronounciation");

    const userfileName = file.filename.replace(/\.[^/.]+$/, "");
    const masterFileName = "referece_pronunciation";

    const {
      userRawFilePath,
      userWavFilePath,
      userTrimmedFilePath,
      normalisedUserWavPath,
      masterRawFilePath,
      masterWavFilePath,
      masterTrimmedFilePath,
      normalisedMasterWavPath,
      plotPath,
    } = await createFileDirectories({
      reqFileName: file.filename,
      userfileName,
      masterFileName,
    });

    // Only keep essential tensor references (no heavy embedding tensors)
    let userTensor: tf.Tensor | null = null;
    let masterTensor: tf.Tensor | null = null;
    let normalisedUserAudio: tf.Tensor | null = null;
    let normalisedMasterAudio: tf.Tensor | null = null;
    let masterTensorScaled: tf.Tensor | null = null;
    let userTensorScaled: tf.Tensor | null = null;

    try {
      let url: string;
      let audioId: string;
      let trustedYorubaWord: string | null = null;

      if (!isInLesson) {
        const masterPronunciation =
          await referenePronunciationRepositories.getPronunciation(
            referencePronunciationId,
          );
        if (!masterPronunciation) {
          throw errorUtilities.createError("Reference file not found", 404);
        }
        // Never silently select a different recording from the one the learner
        // heard. A missing/unknown selection must not produce a misleading score.
        if (voice !== "maleVoice" && voice !== "femaleVoice") {
          throw errorUtilities.createError(
            "Reference voice selection is required (maleVoice or femaleVoice).",
            400,
          );
        }
        // Legacy male URLs for these six entries are intentionally retained
        // for database rollback, but were rejected by the STAGING audio QC.
        // Never silently change the caller's reference: LISTEN must match RECORD.
        const femaleOnlyIds = new Set([
          "6e260b49-089e-4932-bb92-27a7cb97fdb9", // Blood
          "d0df27ba-a5c8-4992-93c8-8546ad24888e", // Chest
          "59e722e7-c4ca-42ca-bab8-10af3840497e", // Hat
          "51f7cc31-3a8a-4393-8f10-6ef2a91ad6d8", // Language
          "e790658f-0e72-46f0-a1ea-c766c3135427", // Nine
          "9d55aed8-088a-4cd9-a2eb-658e1298abd2", // Shoes
        ]);
        if (voice === "maleVoice" && femaleOnlyIds.has(referencePronunciationId)) {
          throw errorUtilities.createError(
            "This word currently uses its approved female reference only. Refresh the practice screen.",
            400,
          );
        }
        url = masterPronunciation.get(voice) as string;
        if (!url || typeof url !== "string") {
          throw errorUtilities.createError(
            "The selected reference recording is unavailable.",
            422,
          );
        }
        trustedYorubaWord = masterPronunciation.get("yorubaWord") as string;

        await getMasterFile(url, masterRawFilePath);

        audioId = masterPronunciation.get("id");
      } else {
        url = isInLessonUrl;
        await getMasterFile(url, masterRawFilePath);
        audioId = isInLessonAudioId;
      }

      logMemoryUsage("Before user audio processing");
      const { tensor: userTensorRaw, raw: userRawAudio } =
        await loadAndTrimAudio({
          rawFilePath: userRawFilePath,
          wavFilePath: userWavFilePath,
          trimmedFilePath: userTrimmedFilePath,
        });
      userTensor = userTensorRaw;

      logMemoryUsage("Before master audio processing");
      const { tensor: masterTensorRaw, raw: masterRawAudio } =
        await loadAndTrimAudio({
          rawFilePath: masterRawFilePath,
          trimmedFilePath: masterTrimmedFilePath,
          wavFilePath: masterWavFilePath,
        });
      masterTensor = masterTensorRaw;

      logMemoryUsage("After audio loading");

      if (isInvalid(userRawAudio)) {
        throw errorUtilities.createError(
          `Your recording was too short or too quiet`,
          500,
        );
      }
      if (isInvalid(masterRawAudio)) {
        throw errorUtilities.createError(
          "Reference audio is too short or too quiet",
          500,
        );
      }

      // Normalize audio after trimming
      normalisedUserAudio = normalizeAudio(userTensor);
      normalisedMasterAudio = normalizeAudio(masterTensor);

      logMemoryUsage("After audio normalization");

      // RMS calculation for monitoring
      const userRMS = await rms(normalisedUserAudio);
      const masterRMS = await rms(normalisedMasterAudio);
      console.log("Ref RMS:", masterRMS);
      console.log("User RMS:", userRMS);

      // Volume matching (keeping for consistency)
      const [masterScaled, userScaled] = await matchVolumes(
        masterTensor,
        userTensor,
      );
      masterTensorScaled = masterScaled;
      userTensorScaled = userScaled;

      logMemoryUsage("After volume matching");

      // Save normalized WAVs for transcription
      await writeWavFile(normalisedUserWavPath, sampleRate, userRawAudio);
      await writeWavFile(normalisedMasterWavPath, sampleRate, masterRawAudio);

      logMemoryUsage("Before transcriptions");

      // Get transcriptions in parallel (this is lightweight)
      const [userTranscription, masterTranscription] = await Promise.all([
        getTranscription(normalisedUserWavPath),
        getTranscription(normalisedMasterWavPath),
      ]);

      logMemoryUsage("After transcriptions");

      // Opt-in pure transcription comparison avoids semantic embeddings awarding
      // high scores for different words. No algorithm here measures lexical tones.
      // Default stays legacy until STAGING recording-based acceptance.
      const useTranscriptScoringV2 = process.env.ZABBOT_PARA_TRANSCRIPT_SCORING_V2 === "true";
      const textBased = useTranscriptScoringV2
        ? { embeddingSimilarity: 0, textSimilarity: transcriptScore(userTranscription, masterTranscription), combinedSimilarity: transcriptScore(userTranscription, masterTranscription) }
        : await getEnhancedTextSimilarity(userTranscription, masterTranscription);
      const { embeddingSimilarity, textSimilarity, combinedSimilarity } = textBased;

      logMemoryUsage("After transcription comparison");

      // Experimental acoustic score is separately gated. Both inputs are the
      // actual, trimmed reference and learner PCM, not their text transcripts.
      // Legacy and transcript-V2 paths are unchanged when the flag is OFF.
      let selectedSimilarity = combinedSimilarity;
      let pitchFeedback: ReturnType<typeof buildParaPitchFeedback> = null;
      let scorePath: ParaScorePath = "legacy-text-only";
      let diagnosticAcoustic: number | null = null;
      let diagnosticSyllable: number | null = null;
      let diagnosticSyllablePattern: number | null = null;
      let diagnosticInterSyllable: number | null = null;
      let diagnosticReferenceAudio: Float32Array | null = null;
      let diagnosticLearnerAudio: Float32Array | null = null;
      let diagnosticTranscriptComponent = combinedSimilarity;
      let asrEvidenceDecision: "retain" | "withhold" | "fallback" | null = null;
      if (process.env.ZABBOT_PARA_ACOUSTIC_SCORING_V1 === "true") {
        // Never silently return the transcript-only score when the experiment
        // is enabled: the same transcript would conceal a failed tone analysis.
        // Both the acoustic score and syllable feedback must use the same
        // speech-only interval. ffmpeg's existing filter only removes leading
        // silence; long trailing gaps can distort voiced-frame duration ratios.
        const acousticReference = isolateActiveSpeech(masterRawAudio);
        const acousticLearner = isolateActiveSpeech(userRawAudio);
        // Ordinary scoring is unchanged for recordings the standard extractor
        // can measure. When it fails on short/quiet vowels, retry pitch
        // extraction with an adaptive amplitude floor and higher periodicity
        // threshold; do not treat a quiet microphone as an invalid word.
        const primaryAcoustic = acousticReference && acousticLearner
          ? compareAcousticTones(acousticReference, acousticLearner)
          : null;
        const recoveryReference = acousticReference ?? masterRawAudio;
        const recoveryLearner = acousticLearner ?? userRawAudio;
        const acoustic = primaryAcoustic ??
          compareRecoveredAcousticTones(recoveryReference, recoveryLearner);
        if (!acoustic) {
          console.warn("Pàrà acoustic comparison unavailable after speech isolation", {
            referenceSamples: acousticReference?.length ?? 0,
            learnerSamples: acousticLearner?.length ?? 0,
          });
          // A recording with insufficient pitch evidence is not a server fault.
          // Never disguise transcript similarity as pronunciation accuracy.
          throw errorUtilities.createError(
            "We could not measure enough clear voiced speech. Please record the word again in a quiet place.",
            422,
          );
        }
        // Provisional blend, pending human-labeled Yorùbá calibration.
        diagnosticAcoustic = acoustic.score;
        diagnosticReferenceAudio = primaryAcoustic ? acousticReference : recoveryReference;
        diagnosticLearnerAudio = primaryAcoustic ? acousticLearner : recoveryLearner;
        const lexicalMatch = transcriptScore(userTranscription, masterTranscription);
        diagnosticTranscriptComponent = lexicalMatch;
        // Only trusted reference pronunciation metadata is eligible. Lesson
        // audio lacks validated syllable text in this request, so retain the
        // previous acoustic scoring rather than guessing text from Whisper.
        const toneEvidence = analyzeYorubaTones(
          trustedYorubaWord,
          primaryAcoustic ? acousticReference! : recoveryReference,
          primaryAcoustic ? acousticLearner! : recoveryLearner,
        );
        if (toneEvidence) {
          // Use syllable-relative motion alongside the whole-word acoustic
          // contour and recognized text. Uncalibrated weights, STAGING only.
          const syllableScore =
            0.65 * toneEvidence.interSyllableScore +
            0.35 * toneEvidence.learnerPatternScore;
          scorePath = "acoustic-syllable-transcript";
          diagnosticSyllable = syllableScore;
          diagnosticSyllablePattern = toneEvidence.learnerPatternScore;
          diagnosticInterSyllable = toneEvidence.interSyllableScore;
          selectedSimilarity =
            0.55 * acoustic.score + 0.25 * syllableScore + 0.20 * lexicalMatch;
          console.info("Pàrà experimental syllable tone diagnostics", {
            expectedPattern: toneEvidence.expectedPattern.join(""),
            referencePatternScore: toneEvidence.referencePatternScore,
            learnerPatternScore: toneEvidence.learnerPatternScore,
            interSyllableScore: toneEvidence.interSyllableScore,
            syllableScore: Math.round(syllableScore * 100) / 100,
            syllableCount: toneEvidence.evidence.length,
          });
        } else {
          // Preserve previous behavior for unsafe/unknown/unalignable text,
          // including reference clips inside Bites.
          scorePath = "acoustic-transcript-fallback";
          selectedSimilarity = acoustic.score * 0.6 + lexicalMatch * 0.4;
        }
        // The conservative ASR evidence gate is separately enabled only
        // for standalone predefined-word Pàrà in STAGING. In-lesson clips
        // have no trusted word mapping, so their existing scoring is unchanged.
        // Active for standalone Pàrà on the STAGING branch under the existing
        // acoustic-scoring gate. No extra environment flag is required.
        const conditionalAsrEnabled = !isInLesson;
        if (conditionalAsrEnabled) {
          // Get estimated syllable alignment even if optional graph rendering
          // is disabled: scoring must not depend on a UI feature flag.
          const qualityFeedback = buildParaPitchFeedback(
            trustedYorubaWord, recoveryReference, recoveryLearner,
            process.env.ZABBOT_PARA_PITCH_GRAPH_OCTAVE_REPAIR_V1 === "true",
          );
          const decision = decideParaAsrEvidence({
            expectedWord: trustedYorubaWord,
            referenceTranscript: masterTranscription,
            learnerTranscript: userTranscription,
            acousticScore: acoustic.score,
            acousticReferenceVoicedFrames: acoustic.referenceVoicedFrames,
            acousticLearnerVoicedFrames: acoustic.learnerVoicedFrames,
            syllableToneScore: diagnosticSyllable,
            referencePatternScore: toneEvidence?.referencePatternScore ?? null,
            alignmentConfidence: qualityFeedback?.confidence ?? null,
          });
          if (decision.kind === "retry") {
            throw errorUtilities.createError(decision.reason, 422);
          }
          selectedSimilarity = decision.score;
          asrEvidenceDecision = decision.kind;
          if (decision.kind === "fallback") {
            scorePath = "acoustic-transcript-fallback";
            diagnosticSyllable = null;
          }
        }
        // API v2 is opt-in and independent of the existing acoustic flag.
        // Only database-owned text is trusted; lesson clips have no safe alignment.
        if (process.env.ZABBOT_PARA_PITCH_FEEDBACK_V2 === "true") {
          pitchFeedback = buildParaPitchFeedback(
            trustedYorubaWord,
            primaryAcoustic ? acousticReference! : recoveryReference,
            primaryAcoustic ? acousticLearner! : recoveryLearner,
            process.env.ZABBOT_PARA_PITCH_GRAPH_OCTAVE_REPAIR_V1 === "true",
          );
        }
        console.info("Pàrà acoustic comparison diagnostics", {
          meanCentsDifference: Math.round(acoustic.meanCentsDifference),
          acousticScore: acoustic.score,
          referenceVoicedFrames: acoustic.referenceVoicedFrames,
          learnerVoicedFrames: acoustic.learnerVoicedFrames,
        });
      }

      const finalScore = Math.round(Math.max(0, Math.min(1, selectedSimilarity)) * 100) / 100;
      // Diagnostic mode changes neither the live score nor the feedback copy.
      // It is opt-in and intended only for the dedicated STAGING backend.
      const scoringDiagnostics = process.env.ZABBOT_PARA_SCORING_DIAGNOSTICS_V1 === "true"
        ? buildParaScoringDiagnostics({
            referenceId: !isInLesson ? audioId : null,
            voice: !isInLesson ? voice : null,
            expectedWord: trustedYorubaWord,
            referenceTranscript: masterTranscription,
            learnerTranscript: userTranscription,
            path: scorePath,
            acousticScore: diagnosticAcoustic,
            syllableScore: diagnosticSyllable,
            syllablePatternScore: diagnosticSyllablePattern,
            interSyllableScore: diagnosticInterSyllable,
            transcriptComponent: diagnosticTranscriptComponent,
            liveScore: finalScore,
            referenceAudio: diagnosticReferenceAudio,
            learnerAudio: diagnosticLearnerAudio,
          })
        : null;

      if (scoringDiagnostics && asrEvidenceDecision) {
        scoringDiagnostics.scoring.effectiveAsrDecision = asrEvidenceDecision;
        scoringDiagnostics.scoring.effectiveWeights = asrEvidenceDecision === "withhold"
          ? { acoustic: 0.55 / 0.8, syllableTone: 0.25 / 0.8, transcript: 0 }
          : asrEvidenceDecision === "fallback"
            ? { acoustic: 0.60, syllableTone: 0, transcript: 0.40 }
            : { acoustic: 0.55, syllableTone: 0.25, transcript: 0.20 };
        scoringDiagnostics.scoring.effectiveScore = finalScore;
      }

      // Create waveform plot (keep this lightweight visualization)
      await plotOverlay(masterRawAudio, userRawAudio, plotPath);
      logMemoryUsage("After plot overlay");

      // Preserve the original user-facing feedback for the existing Pàrà experience.
      let remark = "";
      if (finalScore > 0.85) {
        remark =
          "Excellent! Your pronunciation is perfect or close to perfect.";
      } else if (finalScore > 0.7) {
        remark =
          "Good attempt — there is room for improvement. Listen to recording & try again.";
      } else {
        remark = "Needs improvement — listen and try again.";
      }

      // Upload results
      const plotResult = await uploadToCloudinary({
        path: plotPath,
        folder: "plots",
        assetType: "image",
      });
      const userPronunciationUpload = await uploadToCloudinary({
        path: userWavFilePath,
        folder: "userPronunciations",
        assetType: "video",
      });

      let newuserPronunciationData: UserPronunciation | null = null;

      if (!isInLesson) {
        newuserPronunciationData = await saveUserPronunciation({
          userId,
          pronunciationId: audioId, //masterPronunciation.get("id"),
          recordingUrl: userPronunciationUpload,
          pronuciationPlotUrl: plotResult,
        });
      }

      // Clean up files
      await cleanupFiles([
        userRawFilePath,
        userTrimmedFilePath,
        userWavFilePath,
        normalisedUserWavPath,
        masterRawFilePath,
        masterWavFilePath,
        masterTrimmedFilePath,
        normalisedMasterWavPath,
        plotPath,
      ]);

      await logVerifiedLearningActivity(userId).catch(error =>
        console.error("Unable to credit completed pronunciation practice", error));
      // A completed server-scored attempt qualifies regardless of its score.
      // An unscorable attempt never reaches this success path. Points are
      // capped once per learner-local day by the transactional ledger.
      // Persist verified scoring evidence separately from the points ledger.
      // A points outage must not erase a successfully calculated score/graph.
      // Authenticated retries read ONLY records created by this trusted scorer.
      let pointsAwardStatus: "processed" | "pending" | "unavailable" | "disabled" = "disabled";
      const pointsAwardReference = newuserPronunciationData?.id || v4();
      if (process.env.ZABBOT_POINTS_V1_ENFORCE === "true") {
        try {
          const { creditScoredParaAttempt } = await import(
            "../../../shared/leaderboard/paraCreditRecovery.service"
          );
          pointsAwardStatus = await creditScoredParaAttempt(userId, pointsAwardReference);
        } catch (pointsError) {
          console.error("Pàrà recovery outbox could not be written", pointsError);
          pointsAwardStatus = "unavailable";
        }
      }
      logMemoryUsage("End of comparePronounciation - success");

      return responseUtilities.handleServicesResponse(
        StatusCodes.Created,
        "Pronunciation completed",
        {
          userPronunciationData: newuserPronunciationData,
          remark,
          refTransctipt: masterTranscription,
          userTranscript: userTranscription,
          embeddingSimilarity: embeddingSimilarity,
          textSimilarity: textSimilarity,
          finalScore,
          plot: plotResult,
          pointsAwardStatus,
          pointsAwardReference,
          ...(scoringDiagnostics ? { scoringDiagnostics } : {}),
          ...(!isInLesson ? { referenceVoice: voice, referencePronunciationId: audioId } : {}),
          ...(pitchFeedback ? { pitchFeedback } : {}),
          // Removed dtwPlot to save memory
        },
      );
    } catch (error: any) {
      // Clean up files on error
      await cleanupFiles([
        userRawFilePath,
        userTrimmedFilePath,
        userWavFilePath,
        normalisedUserWavPath,
        masterRawFilePath,
        masterWavFilePath,
        masterTrimmedFilePath,
        normalisedMasterWavPath,
        plotPath,
      ]);

      logMemoryUsage("End of comparePronounciation - error");

      // Preserve intentional client-error statuses (e.g., unscorable audio)
      // instead of incorrectly wrapping them as an internal HTTP 500.
      if (error?.isOperational && error?.statusCode) throw error;
      throw errorUtilities.createError(
        `Error comparing pronunciation: ${error.message}`,
        500,
      );
    } finally {
      // Clean up tensors (much fewer now!)
      safeTensorDispose(userTensor);
      safeTensorDispose(masterTensor);
      safeTensorDispose(normalisedUserAudio);
      safeTensorDispose(normalisedMasterAudio);
      safeTensorDispose(
        masterTensorScaled !== masterTensor ? masterTensorScaled : null,
      );
      safeTensorDispose(userTensorScaled);

      // Force garbage collection if available
      if (global.gc) {
        global.gc();
      }

      logMemoryUsage("After tensor cleanup");
    }
  },
);

const getMasterFile = async (url: string, outputPath: string): Promise<void> => {
  const response = await axios.get(url, { responseType: "stream" });
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    response.data.on("error", reject);
    output.on("error", reject);
    output.on("finish", resolve);
    response.data.pipe(output);
  });
};

const uploadToCloudinary = async ({
  path,
  folder,
  assetType,
}: {
  path: string;
  folder?: string;
  assetType: "image" | "video";
}) => {
  try {
    const audioUrl = await cloudinary.uploader.upload(path, {
      folder,
      resource_type: assetType,
    });
    return audioUrl.secure_url;
  } catch (error: any) {
    throw errorUtilities.createError(
      `Error uploading user pronunciation to cloudinary: ${error.message}`,
      500,
    );
  }
};

// Helper: Promisify ffmpeg save process
const convertAudio = (
  inputPath: string,
  outputPath: string,
  options: (cmd: Ffmpeg.FfmpegCommand) => void,
): Promise<void> => {
  return new Promise((resolve, reject) => {
    const command = Ffmpeg(inputPath);
    options(command);
    command
      .save(outputPath)
      .on("end", () => resolve())
      .on("error", (err) => reject(err));
  });
};

export const loadAndTrimAudio = async ({
  trimmedFilePath,
  wavFilePath,
  rawFilePath,
}: {
  trimmedFilePath: string;
  rawFilePath: string;
  wavFilePath: string;
}): Promise<{
  tensor: tf.Tensor;
  raw: Float32Array;
}> => {
  let tensorAudio: tf.Tensor | null = null;

  try {
    console.log("Converting to WAV...");
    await convertAudio(rawFilePath, wavFilePath, (cmd) =>
      cmd.audioChannels(1).audioFrequency(16000).format("wav"),
    );

    console.log("Trimming silence...");
    await convertAudio(wavFilePath, trimmedFilePath, (cmd) =>
      cmd.audioFilters("silenceremove=1:0:-30dB"),
    );

    console.log("Reading trimmed file...");
    const fileBuffer = await fsPromises.readFile(trimmedFilePath);

    const result = await decode(fileBuffer);
    console.log("Decoded WAV file");

    const rawAudio = result.channelData[0];
    const audioSamples = Array.from(rawAudio) as number[] | any;

    tensorAudio = tf.tensor2d([audioSamples]);

    return {
      tensor: tensorAudio,
      raw: rawAudio,
    };
  } catch (err: any) {
    // Clean up tensor if creation failed
    safeTensorDispose(tensorAudio);
    throw errorUtilities.createError(
      `Error processing audio: ${err.message}`,
      500,
    );
  }
};

const isInvalid = (
  audio: Float32Array | any,
  threshold = 0.01,
  minDuration = 0.5,
): boolean => {
  const isTooShort = audio.length < sampleRate * minDuration;
  // Avoid spreading long audio arrays into function arguments (stack overflow).
  let maxAmplitude = 0;
  for (const sample of audio) {
    if (!Number.isFinite(sample)) return true;
    maxAmplitude = Math.max(maxAmplitude, Math.abs(sample));
  }
  const isTooQuiet = maxAmplitude < threshold;

  return isTooShort || isTooQuiet;
};

const normalizeAudio = (audioTensor: tf.Tensor): tf.Tensor => {
  return tf.tidy(() => {
    // Find the maximum absolute value in the tensor.
    const maxAbsValue = tf.max(tf.abs(audioTensor));
    // Add a small epsilon to prevent division by zero.
    const divisor = tf.add(maxAbsValue, 1e-8);
    // Perform the normalization.
    return tf.div(audioTensor, divisor);
  });
};

const rms = async (tensor: tf.Tensor): Promise<number> => {
  // Use tf.tidy to automatically clean up intermediate tensors
  const rmsValueTensor = tf.tidy(() => {
    const squared = tf.pow(tensor, 2);
    const mean = tf.mean(squared);
    return tf.sqrt(mean);
  });

  const rmsValue = (await rmsValueTensor.data())[0];
  rmsValueTensor.dispose();

  return rmsValue;
};

const matchVolumes = async (
  masterTensor: tf.Tensor,
  userTensor: tf.Tensor,
): Promise<[tf.Tensor, tf.Tensor]> => {
  const masterRms = await rms(masterTensor);
  const userRms = await rms(userTensor);

  const scalingFactor = masterRms / (userRms + 1e-8);

  const userTensorScaled = tf.tidy(() => {
    return tf.mul(userTensor, tf.scalar(scalingFactor));
  });

  return [masterTensor, userTensorScaled];
};

const writeWavFile = async (
  path: string,
  sampleRate: number,
  audioData: Float32Array,
): Promise<void> => {
  const wav = new WaveFile();
  wav.fromScratch(1, sampleRate, "32f", audioData);
  const buffer = wav.toBuffer();
  await fsPromises.writeFile(path, buffer);
  console.log(`WAV file written successfully`);
};

const getTranscription = async (filePath: string) => {
  const file = fs.createReadStream(filePath);

  const response = await openai.audio.transcriptions.create({
    model: "whisper-1",
    file: file,
  });
  return response.text;
};

const plotOverlay = async (
  refData: Float32Array,
  userData: Float32Array,
  outputPath: string,
): Promise<void> => {
  const width = 1000;
  const height = 400;
  const minLen = Math.min(refData.length, userData.length);
  const labels = Array.from({ length: minLen }, (_, i) => i);

  const refSlice = Array.from(refData.slice(0, minLen));
  const userSlice = Array.from(userData.slice(0, minLen));

  const configuration = {
    type: "line" as const,
    data: {
      labels: labels,
      datasets: [
        {
          label: "Reference",
          data: refSlice,
          borderColor: "blue",
          fill: false,
          pointRadius: 0,
          borderWidth: 1,
        },
        {
          label: "User",
          data: userSlice,
          borderColor: "red",
          fill: false,
          pointRadius: 0,
          borderWidth: 1,
        },
      ],
    },
    options: {
      responsive: false,
      plugins: {
        title: {
          display: true,
          text: "Overlay of Trimmed Reference and User Waveforms",
        },
        legend: {
          display: true,
          position: "top" as const,
        },
      },
      scales: {
        x: {
          title: {
            display: true,
            text: "Sample Index",
          },
        },
        y: {
          title: {
            display: true,
            text: "Amplitude",
          },
        },
      },
    },
  };

  const canvas = new ChartJSNodeCanvas({ width, height });
  const imageBuffer = await canvas.renderToBuffer(configuration);
  await writeFile(outputPath, imageBuffer);
};

const saveUserPronunciation = async ({
  userId,
  pronuciationPlotUrl,
  recordingUrl,
  pronunciationId,
}: {
  userId: string;
  pronunciationId: string;
  recordingUrl: string;
  pronuciationPlotUrl: string;
}): Promise<UserPronunciation> => {
  const userPronunciationData = {
    id: v4(),
    userId,
    pronunciationId,
    recordingUrl,
    pronuciationPlotUrl,
  };

  return userPronunciationRepositories.addPronunciation(userPronunciationData);
};

const createFileDirectories = async ({
  userfileName,
  masterFileName,
  reqFileName,
}: {
  userfileName: string;
  masterFileName: string;
  reqFileName: string;
}) => {
  const userRawFilePath = path.join(
    __dirname,
    "../utilities/audioFiles/uploads/raw",
    reqFileName,
  );
  const paths: Record<string, string> = {
    userRawFilePath,
  };

  const userFilePaths = {
    userWavFilePath: "../utilities/audioFiles/uploads/wavs",
    userTrimmedFilePath: "../utilities/audioFiles/uploads/trimmed",
    normalisedUserWavPath: "../utilities/audioFiles/uploads/normalized",
  };
  for (let key in userFilePaths) {
    const directory = path.join(
      __dirname,
      userFilePaths[key as keyof typeof userFilePaths],
    );
    await fsPromises.mkdir(directory, { recursive: true });
    paths[key] = path.join(directory, `${userfileName}.wav`);
  }

  const masterFilePaths = {
    masterRawFilePath: "../utilities/audioFiles/master/raw",
    masterWavFilePath: "../utilities/audioFiles/master/wavs",
    masterTrimmedFilePath: "../utilities/audioFiles/master/trimmed",
    normalisedMasterWavPath: "../utilities/audioFiles/master/normalized",
  };
  for (let key in masterFilePaths) {
    const directory = path.join(
      __dirname,
      masterFilePaths[key as keyof typeof masterFilePaths],
    );
    await fsPromises.mkdir(directory, { recursive: true });
    paths[key] = path.join(directory, `${masterFileName}.wav`);
  }

  const plotPaths = {
    plotPath: "../utilities/audioFiles/plots",
  };
  for (let key in plotPaths) {
    const directory = path.join(
      __dirname,
      plotPaths[key as keyof typeof plotPaths],
    );
    await fsPromises.mkdir(directory, { recursive: true });
    if (key && typeof key === "string" && key.includes("Path")) {
      const suffix = key.split("Path")[0];
      paths[key] = path.join(directory, `${userfileName}_${suffix}.png`);
    }
    // const suffix = key.split("Path")[0];
    // paths[key] = path.join(directory, `${userfileName}_${suffix}.png`);
  }
  return paths;
};

export default {
  comparePronounciation,
};
