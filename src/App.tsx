import React, { useState, useRef, useCallback, useEffect, useMemo, Suspense } from 'react';
import {
  ImageItem,
  PipelineConfig,
  CustomCropBox,
  ToolId,
  NoticeBanner,
  LiveSizeEstimate,
} from './types';
import {
  ALL_TOOLS,
  INTERNAL_TOOLS,
  getDefaultConfigForTool,
  getDropzoneCopyForTool,
} from './data/tools';
import {
  snapshotDataTransfer,
  extractFilesFromSnapshot,
  isImageFileOrMagic,
} from './utils/fileExtractor';
import { isFileHeifOrHeic, decodeHeifFileToJpeg } from './utils/heicDecoder';
import {
  processSingleImage,
  getConfigSignature,
  createThumbnailUrl,
} from './utils/imageProcessor';
import { supportsAvifEncoding } from './utils/exifAndDpi';
import { HeaderNav } from './components/HeaderNav';
import { HomeHub } from './components/HomeHub';
import { ToolControlBar } from './components/ToolControlBar';
import { ExportBar } from './components/ExportBar';
import { ImageGrid } from './components/ImageGrid';
import { ProgressBanner, ActivityProgress } from './components/ProgressBanner';
import { SwitchToolDialog } from './components/SwitchToolDialog';
import {
  ArrowLeft,
  FolderUp,
  ImagePlus,
  Trash2,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Info,
  X,
  Loader2,
} from 'lucide-react';

const InspectorModal = React.lazy(() =>
  import('./components/InspectorModal').then((m) => ({ default: m.InspectorModal }))
);
const LegalModal = React.lazy(() =>
  import('./components/LegalModal').then((m) => ({ default: m.LegalModal }))
);
const MockupStudio = React.lazy(() =>
  import('./components/MockupStudio').then((m) => ({ default: m.MockupStudio }))
);
const PrivacyBlurEditor = React.lazy(() =>
  import('./components/PrivacyBlurEditor').then((m) => ({ default: m.PrivacyBlurEditor }))
);

const VALID_INTERNAL_TOOL_IDS = new Set<ToolId>(INTERNAL_TOOLS.map((t) => t.id));

function readToolFromHash(): ToolId | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as ToolId;
  return VALID_INTERNAL_TOOL_IDS.has(raw) ? raw : null;
}

export function App() {
  const [selectedTool, setSelectedTool] = useState<ToolId | null>(() => readToolFromHash());
  const [items, setItems] = useState<ImageItem[]>([]);
  const [config, setConfig] = useState<PipelineConfig>(() =>
    getDefaultConfigForTool(readToolFromHash() || 'resize-compress')
  );
  const [liveEstimate, setLiveEstimate] = useState<LiveSizeEstimate | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isBatchProcessing, setIsBatchProcessing] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    status: string;
    percent?: number;
  }>({
    current: 0,
    total: 0,
    status: '',
  });
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isLegalModalOpen, setIsLegalModalOpen] = useState(false);
  const [avifSupported, setAvifSupported] = useState(true);
  const [checkerboardDark, setCheckerboardDark] = useState(false);
  const [pendingSwitchTool, setPendingSwitchTool] = useState<ToolId | null | undefined>(undefined);
  const [notice, setNotice] = useState<NoticeBanner | null>(null);
  const [uploadProgress, setUploadProgress] = useState<ActivityProgress>({
    active: false,
    phase: 'importing',
    title: '',
    detail: '',
    current: 0,
    total: 0,
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const progressHideTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const cancelOperationRef = useRef(false);
  const dragDepthRef = useRef(0);
  const estimateSeqRef = useRef(0);
  const watermarkLogoUrlRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    watermarkLogoUrlRef.current = config.watermarkLogoUrl;
  }, [config.watermarkLogoUrl]);

  useEffect(() => {
    return () => {
      if (watermarkLogoUrlRef.current) {
        URL.revokeObjectURL(watermarkLogoUrlRef.current);
      }
    };
  }, []);

  const syncToolHash = useCallback((toolId: ToolId | null, replace = false) => {
    if (typeof window === 'undefined') return;
    const nextHash = toolId ? `#${toolId}` : '';
    if (window.location.hash === nextHash || (!toolId && !window.location.hash)) return;
    const nextUrl = `${window.location.pathname}${window.location.search}${nextHash}`;
    if (replace) {
      window.history.replaceState(null, '', nextUrl);
    } else {
      window.history.pushState(null, '', nextUrl);
    }
  }, []);

  // Detect browser Canvas AVIF encoding support once on mount
  useEffect(() => {
    supportsAvifEncoding().then((supported) => setAvifSupported(supported));
  }, []);

  const showNotice = useCallback((kind: NoticeBanner['kind'], message: string) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice({ id: String(Date.now()), kind, message });
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 5000);
  }, []);

  const clearProgressHideTimer = useCallback(() => {
    if (progressHideTimerRef.current !== null) {
      window.clearTimeout(progressHideTimerRef.current);
      progressHideTimerRef.current = null;
    }
  }, []);

  const hideUploadProgress = useCallback(() => {
    clearProgressHideTimer();
    setUploadProgress((prev) => (prev.active ? { ...prev, active: false } : prev));
  }, [clearProgressHideTimer]);

  const scheduleHideUploadProgress = useCallback(
    (delayMs = 2200) => {
      clearProgressHideTimer();
      progressHideTimerRef.current = window.setTimeout(() => {
        progressHideTimerRef.current = null;
        setUploadProgress((prev) => (prev.phase === 'done' ? { ...prev, active: false } : prev));
      }, delayMs);
    },
    [clearProgressHideTimer]
  );

  useEffect(() => {
    return () => {
      clearProgressHideTimer();
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, [clearProgressHideTimer]);

  const purgeItemsFromMemory = useCallback(() => {
    cancelOperationRef.current = true;
    hideUploadProgress();
    setItems((prev) => {
      prev.forEach((it) => {
        URL.revokeObjectURL(it.originalUrl);
        if (it.thumbnailUrl) URL.revokeObjectURL(it.thumbnailUrl);
        if (it.processedUrl) URL.revokeObjectURL(it.processedUrl);
        if (it.processedThumbUrl) URL.revokeObjectURL(it.processedThumbUrl);
      });
      return [];
    });
    setInspectedId(null);
    setLiveEstimate(null);
  }, [hideUploadProgress]);

  const applyToolSelectionImmediate = useCallback(
    (toolId: ToolId | null, options?: { skipHistory?: boolean }) => {
      purgeItemsFromMemory();
      setSelectedTool(toolId);
      if (toolId) {
        setConfig(getDefaultConfigForTool(toolId));
        setCheckerboardDark(toolId === 'logo-white');
      }
      if (!options?.skipHistory) {
        syncToolHash(toolId);
      }
    },
    [purgeItemsFromMemory, syncToolHash]
  );

  // Support browser Back / Forward and direct URL hash links (#privacy-blur, #logo-white, etc.)
  useEffect(() => {
    const onHashChange = () => {
      const nextTool = readToolFromHash();
      if (nextTool === selectedTool) return;
      applyToolSelectionImmediate(nextTool, { skipHistory: true });
    };
    window.addEventListener('popstate', onHashChange);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('popstate', onHashChange);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [selectedTool, applyToolSelectionImmediate]);

  // Safe tool navigation: prompt if images are currently loaded
  const handleRequestSelectTool = useCallback(
    (toolId: ToolId | null) => {
      if (toolId === selectedTool) return;
      if (items.length > 0) {
        setPendingSwitchTool(toolId);
      } else {
        applyToolSelectionImmediate(toolId);
      }
    },
    [selectedTool, items.length, applyToolSelectionImmediate]
  );

  const updateConfig = useCallback((partial: Partial<PipelineConfig>) => {
    setConfig((prev) => ({ ...prev, ...partial }));
  }, []);

  const updateItem = useCallback((id: string, partial: Partial<ImageItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...partial } : it)));
  }, []);

  const currentConfigSig = useMemo(() => getConfigSignature(config), [config]);

  const handleProcessSingle = useCallback(
    async (item: ImageItem, idx?: number, overrideConfig?: PipelineConfig) => {
      const activeCfg = overrideConfig || config;
      const cfgSig = getConfigSignature(activeCfg);
      const index = idx !== undefined ? idx : items.findIndex((i) => i.id === item.id);
      updateItem(item.id, { status: 'processing', errorMsg: undefined });
      try {
        const res = await processSingleImage(item, index >= 0 ? index : 0, activeCfg, (msg) => {
          setBatchProgress((p) => ({ ...p, status: msg }));
        });
        if (item.processedUrl) URL.revokeObjectURL(item.processedUrl);
        if (item.processedThumbUrl) URL.revokeObjectURL(item.processedThumbUrl);
        const processedUrl = URL.createObjectURL(res.blob);
        const preserveAlpha = res.blob.type === 'image/png' || res.blob.type === 'image/webp' || res.blob.type === 'image/svg+xml';
        const processedThumbUrl =
          Math.max(res.width, res.height) > 800 && res.blob.type !== 'image/svg+xml'
            ? await createThumbnailUrl(processedUrl, 640, preserveAlpha)
            : undefined;
        updateItem(item.id, {
          status: 'done',
          processedBlob: res.blob,
          processedUrl,
          processedThumbUrl,
          processedWidth: res.width,
          processedHeight: res.height,
          processedSize: res.blob.size,
          outputFileName: res.outputFileName,
          processedConfigSig: cfgSig,
        });
      } catch (err: any) {
        updateItem(item.id, {
          status: 'error',
          errorMsg: err?.message || 'Erreur de traitement',
        });
      }
    },
    [config, items, updateItem]
  );

  const ingestFiles = useCallback(
    async (
      extracted: { file: File; relativePath: string }[],
      autoOpenTool?: ToolId,
      forceConfig?: PipelineConfig
    ) => {
      if (extracted.length === 0) {
        hideUploadProgress();
        return;
      }

      cancelOperationRef.current = false;
      clearProgressHideTimer();

      const targetTool = forceConfig ? autoOpenTool || selectedTool : selectedTool || autoOpenTool || null;
      const activeCfg = forceConfig
        ? forceConfig
        : selectedTool
        ? config
        : autoOpenTool
        ? getDefaultConfigForTool(autoOpenTool)
        : config;

      if (!selectedTool && autoOpenTool) {
        setSelectedTool(autoOpenTool);
        setConfig(activeCfg);
        setCheckerboardDark(autoOpenTool === 'logo-white');
        syncToolHash(autoOpenTool);
      }

      const totalFiles = extracted.length;
      const needsAutoProcess =
        targetTool === 'veol-thumb' ||
        targetTool === 'veol-banner' ||
        targetTool === 'logo-white';

      setUploadProgress({
        active: true,
        phase: 'importing',
        title: totalFiles > 1 ? `Importation de ${totalFiles} images…` : 'Importation de l’image…',
        detail: 'Vérification des formats et signatures (HEIC, JPG, PNG, WebP, SVG)…',
        current: 0,
        total: totalFiles,
        percent: 0,
      });
      await yieldToPaint();

      const heifFlags = await Promise.all(extracted.map(({ file }) => isFileHeifOrHeic(file)));
      const stepsPerFile = needsAutoProcess ? 2 : 1;
      const totalSteps = totalFiles * stepsPerFile;

      let errorCount = 0;
      let importedCount = 0;

      try {
        for (let idx = 0; idx < totalFiles; idx++) {
          if (cancelOperationRef.current) break;

          const { file, relativePath } = extracted[idx];
          const baseStep = idx * stepsPerFile;
          let actualFile = file;
          let decodeErr: string | undefined;

          if (heifFlags[idx]) {
            setUploadProgress({
              active: true,
              phase: 'decoding',
              title:
                totalFiles > 1 ? 'Décodage HEIC / HEIF en cours…' : 'Décodage HEIC / HEIF local…',
              currentFile: file.name,
              detail: 'Préparation du décodeur HEIC…',
              current: idx + 1,
              total: totalFiles,
              percent: Math.round(((baseStep + 0.15) / totalSteps) * 100),
            });
            await yieldToPaint();

            const res = await decodeHeifFileToJpeg(file, (stage) => {
              setUploadProgress((prev) => ({ ...prev, detail: stage }));
            });
            if (cancelOperationRef.current) break;
            actualFile = res.file;
            decodeErr = res.error;
          } else {
            setUploadProgress({
              active: true,
              phase: 'importing',
              title: totalFiles > 1 ? 'Importation des images…' : 'Importation de l’image…',
              currentFile: file.name,
              detail: 'Lecture et génération de l’aperçu local…',
              current: idx + 1,
              total: totalFiles,
              percent: Math.round(((baseStep + 0.35) / totalSteps) * 100),
            });
            if (totalFiles <= 24 || idx % 3 === 0) {
              await yieldToPaint();
            }
          }

          const url = URL.createObjectURL(actualFile);
          const dims = await getImageDimensions(url);
          const isSvg = actualFile.type === 'image/svg+xml' || /\.svg$/i.test(actualFile.name);
          const preserveAlpha =
            actualFile.type === 'image/png' || actualFile.type === 'image/webp' || actualFile.type === 'image/gif';
          const thumbnailUrl =
            !isSvg && Math.max(dims.width, dims.height) > 800
              ? await createThumbnailUrl(url, 640, preserveAlpha)
              : undefined;
          const convertedExt =
            actualFile.type === 'image/png'
              ? '.png'
              : actualFile.type === 'image/webp'
              ? '.webp'
              : actualFile.type === 'image/avif'
              ? '.avif'
              : '.jpg';

          const isErr = dims.width === 0;
          if (isErr) errorCount++;

          const newItem: ImageItem = {
            id: `${actualFile.name}-${actualFile.size}-${Math.random().toString(36).slice(2, 9)}`,
            file: actualFile,
            relativePath:
              heifFlags[idx] && relativePath
                ? relativePath.replace(/\.(heic|heif|hif)$/i, convertedExt)
                : relativePath || actualFile.name,
            originalUrl: url,
            thumbnailUrl,
            originalWidth: dims.width,
            originalHeight: dims.height,
            originalSize: actualFile.size,
            panX: 0.5,
            panY: 0.5,
            zoom: 1,
            status: isErr ? 'error' : 'idle',
            errorMsg: isErr
              ? decodeErr || 'Format HEIF/HEIC non décodable ou fichier corrompu'
              : undefined,
          };

          importedCount++;
          setItems((prev) => [...prev, newItem]);

          if (needsAutoProcess && !isErr && !cancelOperationRef.current) {
            setUploadProgress({
              active: true,
              phase: 'processing',
              title:
                targetTool === 'logo-white'
                  ? 'Passage en blanc automatique…'
                  : 'Cadrage VEOL automatique…',
              currentFile: newItem.file.name,
              detail:
                targetTool === 'logo-white'
                  ? 'Suppression du fond clair et teinte monochrome…'
                  : 'Recadrage et passage en 72 ppp…',
              current: idx + 1,
              total: totalFiles,
              percent: Math.round(((baseStep + 1.2) / totalSteps) * 100),
            });
            await yieldToPaint();
            await handleProcessSingle(newItem, idx, activeCfg);
          }

          setUploadProgress((prev) => ({
            ...prev,
            percent: Math.round((((idx + 1) * stepsPerFile) / totalSteps) * 100),
          }));
        }

        if (cancelOperationRef.current) {
          setUploadProgress({
            active: true,
            phase: 'done',
            title: 'Importation annulée',
            detail: `${importedCount} image${importedCount > 1 ? 's' : ''} déjà chargée${importedCount > 1 ? 's' : ''}`,
            current: importedCount,
            total: totalFiles,
            percent: 100,
          });
          scheduleHideUploadProgress(2200);
          return;
        }

        const successCount = totalFiles - errorCount;
        setUploadProgress({
          active: true,
          phase: 'done',
          title:
            totalFiles > 1 ? `${totalFiles} images importées` : 'Image importée et prête',
          detail:
            errorCount > 0
              ? `${successCount} prête(s) • ${errorCount} non décodable(s)`
              : needsAutoProcess
              ? 'Importation et traitement automatique terminés (100 % local)'
              : 'Prêt pour le traitement (100 % local)',
          current: totalFiles,
          total: totalFiles,
          percent: 100,
        });
        scheduleHideUploadProgress(2200);
      } catch (err: any) {
        setUploadProgress({
          active: true,
          phase: 'done',
          title: 'Import interrompu',
          detail: err?.message || 'Une erreur est survenue pendant l’importation',
          current: importedCount,
          total: totalFiles,
          percent: 100,
        });
        scheduleHideUploadProgress(3500);
      }
    },
    [
      selectedTool,
      config,
      handleProcessSingle,
      clearProgressHideTimer,
      hideUploadProgress,
      scheduleHideUploadProgress,
      syncToolHash,
    ]
  );

  // Chain processed (or original) files into another Penl.img tool seamlessly
  const handleChainFilesToTool = useCallback(
    async (files: { file: File; relativePath: string }[], targetTool: ToolId) => {
      if (files.length === 0) return;
      const nextCfg = getDefaultConfigForTool(targetTool);
      purgeItemsFromMemory();
      setSelectedTool(targetTool);
      setConfig(nextCfg);
      setCheckerboardDark(targetTool === 'logo-white');
      syncToolHash(targetTool);
      await yieldToPaint();
      await ingestFiles(files, targetTool, nextCfg);
      const targetMeta = ALL_TOOLS.find((t) => t.id === targetTool);
      showNotice(
        'info',
        `${files.length} image${files.length > 1 ? 's' : ''} transférée${files.length > 1 ? 's' : ''} vers « ${targetMeta?.title || targetTool} ».`
      );
    },
    [purgeItemsFromMemory, ingestFiles, showNotice, syncToolHash]
  );

  const handleChainCurrentItems = useCallback(
    async (targetTool: ToolId) => {
      const files: { file: File; relativePath: string }[] = items
        .filter((it) => it.status !== 'error')
        .map((it) => {
          if (it.processedBlob) {
            const name = it.outputFileName || it.file.name;
            return {
              file: new File([it.processedBlob], name, { type: it.processedBlob.type }),
              relativePath: name,
            };
          }
          return { file: it.file, relativePath: it.relativePath || it.file.name };
        });
      await handleChainFilesToTool(files, targetTool);
    },
    [items, handleChainFilesToTool]
  );

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    // Synchronously snapshot FileList before resetting input or awaiting yieldToPaint
    const selectedFiles = Array.from(fileList);
    e.target.value = '';

    cancelOperationRef.current = false;
    clearProgressHideTimer();
    setUploadProgress({
      active: true,
      phase: 'scanning',
      title: 'Lecture des fichiers sélectionnés…',
      detail: `Filtrage des images sur ${selectedFiles.length} élément${selectedFiles.length > 1 ? 's' : ''}…`,
      current: 0,
      total: 0,
      percent: undefined,
    });
    await yieldToPaint();

    const list: { file: File; relativePath: string }[] = [];
    for (let i = 0; i < selectedFiles.length; i++) {
      const f = selectedFiles[i];
      if (await isImageFileOrMagic(f)) {
        const rel = (f as any).webkitRelativePath || f.name;
        list.push({ file: f, relativePath: rel });
      }
    }
    if (list.length === 0) {
      hideUploadProgress();
      showNotice('warning', 'Aucune image compatible détectée dans votre sélection.');
      return;
    }
    await ingestFiles(list);
  };

  const isFileDrag = (e: React.DragEvent): boolean =>
    Array.from(e.dataTransfer?.types || []).includes('Files');

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingOver(false);

    // CRITICAL: Capture DataTransfer items/entries/files synchronously BEFORE any await,
    // otherwise browsers switch DataTransfer to protected mode and empty it.
    const snapshot = snapshotDataTransfer(e.dataTransfer);
    if (!snapshot.hasAnyFiles) {
      return;
    }

    cancelOperationRef.current = false;
    clearProgressHideTimer();
    setUploadProgress({
      active: true,
      phase: 'scanning',
      title: 'Analyse des fichiers déposés…',
      detail: 'Exploration des dossiers et recherche des images…',
      current: 0,
      total: 0,
      percent: undefined,
    });
    await yieldToPaint();

    let extracted: { file: File; relativePath: string }[] = [];
    try {
      let lastUpdate = 0;
      extracted = await extractFilesFromSnapshot(snapshot, (foundCount, currentName) => {
        const now = performance.now();
        if (now - lastUpdate > 60 || foundCount <= 5) {
          lastUpdate = now;
          setUploadProgress({
            active: true,
            phase: 'scanning',
            title: 'Exploration du dossier en cours…',
            currentFile: currentName,
            detail: `${foundCount} image${foundCount > 1 ? 's' : ''} détectée${foundCount > 1 ? 's' : ''}`,
            current: foundCount,
            total: 0,
            percent: undefined,
          });
        }
      });
    } catch {
      hideUploadProgress();
      showNotice('warning', 'Aucun fichier image compatible trouvé dans les éléments déposés.');
      return;
    }

    if (extracted.length === 0) {
      hideUploadProgress();
      showNotice('warning', 'Aucun fichier image compatible trouvé dans les éléments déposés.');
      return;
    }
    await ingestFiles(extracted, 'resize-compress');
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) {
        URL.revokeObjectURL(target.originalUrl);
        if (target.thumbnailUrl) URL.revokeObjectURL(target.thumbnailUrl);
        if (target.processedUrl) URL.revokeObjectURL(target.processedUrl);
        if (target.processedThumbUrl) URL.revokeObjectURL(target.processedThumbUrl);
      }
      return prev.filter((i) => i.id !== id);
    });
  };

  const handleProcessAll = useCallback(async () => {
    if (items.length === 0 || isBatchProcessing) return;
    cancelOperationRef.current = false;
    setIsBatchProcessing(true);
    setBatchProgress({ current: 0, total: items.length, status: 'Préparation…', percent: 0 });
    await yieldToPaint();

    for (let i = 0; i < items.length; i++) {
      if (cancelOperationRef.current) break;
      setBatchProgress({
        current: i + 1,
        total: items.length,
        status: `${i + 1}/${items.length} • ${items[i].file.name}`,
        percent: Math.round(((i + 0.5) / items.length) * 100),
      });
      await yieldToPaint();
      await handleProcessSingle(items[i], i);
    }

    setIsBatchProcessing(false);
    setBatchProgress({
      current: items.length,
      total: items.length,
      status: cancelOperationRef.current ? 'Annulé' : 'Terminé',
      percent: 100,
    });
  }, [items, isBatchProcessing, handleProcessSingle]);

  // Live pre-export weight estimation for Resize & Compress / Convert on first image
  const firstEstimateItem = items[0];
  useEffect(() => {
    if (
      (selectedTool !== 'resize-compress' && selectedTool !== 'convert') ||
      !firstEstimateItem ||
      firstEstimateItem.status === 'error' ||
      firstEstimateItem.originalWidth === 0
    ) {
      setLiveEstimate(null);
      return;
    }

    const seq = ++estimateSeqRef.current;
    setLiveEstimate((prev) => ({
      loading: true,
      itemId: firstEstimateItem.id,
      originalSize: firstEstimateItem.originalSize,
      estimatedSize: prev?.itemId === firstEstimateItem.id ? prev.estimatedSize : firstEstimateItem.originalSize,
      estimatedWidth: prev?.itemId === firstEstimateItem.id ? prev.estimatedWidth : firstEstimateItem.originalWidth,
      estimatedHeight: prev?.itemId === firstEstimateItem.id ? prev.estimatedHeight : firstEstimateItem.originalHeight,
      savedPercent: prev?.itemId === firstEstimateItem.id ? prev.savedPercent : 0,
      formatLabel: prev?.itemId === firstEstimateItem.id ? prev.formatLabel : '…',
    }));

    const timer = window.setTimeout(async () => {
      try {
        const res = await processSingleImage(firstEstimateItem, 0, config);
        if (estimateSeqRef.current !== seq) return;
        const mime = res.blob.type || 'image/jpeg';
        const formatLabel = mime.replace('image/', '').toUpperCase().replace('JPEG', 'JPG');
        const savedPercent =
          firstEstimateItem.originalSize > 0
            ? Math.round(((firstEstimateItem.originalSize - res.blob.size) / firstEstimateItem.originalSize) * 100)
            : 0;
        setLiveEstimate({
          loading: false,
          itemId: firstEstimateItem.id,
          originalSize: firstEstimateItem.originalSize,
          estimatedSize: res.blob.size,
          estimatedWidth: res.width,
          estimatedHeight: res.height,
          savedPercent,
          formatLabel,
        });
      } catch {
        if (estimateSeqRef.current === seq) {
          setLiveEstimate(null);
        }
      }
    }, 240);

    return () => {
      window.clearTimeout(timer);
    };
  }, [selectedTool, currentConfigSig, firstEstimateItem?.id, firstEstimateItem?.status, firstEstimateItem?.originalSize]);

  // Smooth debounced live preview when tweaking visual sliders in Logo en Blanc / Retirer le fond / Filigrane (small batches)
  const autoReprocessTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      (selectedTool !== 'logo-white' && selectedTool !== 'remove-bg' && selectedTool !== 'watermark') ||
      items.length === 0 ||
      items.length > 6 ||
      isBatchProcessing ||
      uploadProgress.active
    ) {
      return;
    }
    const anyDoneAndStale = items.some(
      (it) =>
        it.status === 'done' &&
        Boolean(it.processedConfigSig) &&
        it.processedConfigSig !== currentConfigSig
    );
    if (!anyDoneAndStale) return;

    if (autoReprocessTimerRef.current !== null) {
      window.clearTimeout(autoReprocessTimerRef.current);
    }
    autoReprocessTimerRef.current = window.setTimeout(() => {
      handleProcessAll();
    }, 260);

    return () => {
      if (autoReprocessTimerRef.current !== null) {
        window.clearTimeout(autoReprocessTimerRef.current);
      }
    };
  }, [selectedTool, currentConfigSig, items, isBatchProcessing, uploadProgress.active, handleProcessAll]);

  const handleCopyClipboard = async (item: ImageItem) => {
    const blob = item.processedBlob;
    if (!blob) return;
    try {
      let pngBlob = blob;
      if (blob.type !== 'image/png') {
        const url = URL.createObjectURL(blob);
        const img = await loadImageElement(url);
        URL.revokeObjectURL(url);
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d')!.drawImage(img, 0, 0);
        pngBlob = await new Promise<Blob>((res, rej) =>
          c.toBlob((b) => (b ? res(b) : rej(new Error('Erreur génération PNG'))), 'image/png')
        );
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 2000);
    } catch (err: any) {
      showNotice('error', 'Impossible de copier dans le presse-papier : ' + (err?.message || err));
    }
  };

  const handleVeolDownload = async () => {
    if (items.length === 0 || isBatchProcessing) return;
    cancelOperationRef.current = false;
    setIsBatchProcessing(true);
    setBatchProgress({ current: 0, total: items.length, status: 'Préparation…', percent: 0 });
    await yieldToPaint();

    const cfgSig = getConfigSignature(config);
    const outBlobs: { name: string; blob: Blob }[] = [];

    for (let i = 0; i < items.length; i++) {
      if (cancelOperationRef.current) break;
      const it = items[i];
      setBatchProgress({
        current: i + 1,
        total: items.length,
        status: `${i + 1}/${items.length} • ${it.file.name}`,
        percent: Math.round(((i + 0.5) / items.length) * 100),
      });
      await yieldToPaint();
      const res = await processSingleImage(it, i, config);
      if (it.processedUrl) URL.revokeObjectURL(it.processedUrl);
      const processedUrl = URL.createObjectURL(res.blob);
      updateItem(it.id, {
        status: 'done',
        processedBlob: res.blob,
        processedUrl,
        processedWidth: res.width,
        processedHeight: res.height,
        processedSize: res.blob.size,
        outputFileName: res.outputFileName,
        processedConfigSig: cfgSig,
      });
      outBlobs.push({ name: res.outputFileName, blob: res.blob });
    }

    if (!cancelOperationRef.current) {
      if (outBlobs.length === 1) {
        const url = URL.createObjectURL(outBlobs[0].blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = outBlobs[0].name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        showNotice('success', `Visuel VEOL téléchargé (${outBlobs[0].name}).`);
      } else if (outBlobs.length > 1) {
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        outBlobs.forEach((f) => zip.file(f.name, f.blob));
        const content = await zip.generateAsync({ type: 'blob' }, (meta) => {
          setBatchProgress({
            current: outBlobs.length,
            total: outBlobs.length,
            status: `Création de l’archive ZIP (${Math.round(meta.percent)}%)…`,
            percent: Math.round(meta.percent),
          });
        });
        const url = URL.createObjectURL(content);
        const a = document.createElement('a');
        a.href = url;
        a.download = `penl_img_${selectedTool}_${outBlobs.length}.zip`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        showNotice('success', `${outBlobs.length} visuels VEOL exportés en ZIP.`);
      }
    }

    setIsBatchProcessing(false);
  };

  // Process all items and immediately trigger download (single file or ZIP archive)
  const handleProcessAndDownload = useCallback(async () => {
    if (items.length === 0 || isBatchProcessing) return;
    cancelOperationRef.current = false;
    setIsBatchProcessing(true);
    setBatchProgress({ current: 0, total: items.length, status: 'Préparation…', percent: 0 });
    await yieldToPaint();

    const cfgSig = getConfigSignature(config);
    const outBlobs: { name: string; blob: Blob }[] = [];

    for (let i = 0; i < items.length; i++) {
      if (cancelOperationRef.current) break;
      const it = items[i];
      if (it.status === 'error' || it.originalWidth === 0) continue;
      setBatchProgress({
        current: i + 1,
        total: items.length,
        status: `${i + 1}/${items.length} • ${it.file.name}`,
        percent: Math.round(((i + 0.5) / items.length) * 100),
      });
      await yieldToPaint();
      try {
        const res = await processSingleImage(it, i, config);
        if (it.processedUrl) URL.revokeObjectURL(it.processedUrl);
        if (it.processedThumbUrl) URL.revokeObjectURL(it.processedThumbUrl);
        const processedUrl = URL.createObjectURL(res.blob);
        const preserveAlpha =
          res.blob.type === 'image/png' || res.blob.type === 'image/webp' || res.blob.type === 'image/svg+xml';
        const processedThumbUrl =
          Math.max(res.width, res.height) > 800 && res.blob.type !== 'image/svg+xml'
            ? await createThumbnailUrl(processedUrl, 640, preserveAlpha)
            : undefined;
        updateItem(it.id, {
          status: 'done',
          processedBlob: res.blob,
          processedUrl,
          processedThumbUrl,
          processedWidth: res.width,
          processedHeight: res.height,
          processedSize: res.blob.size,
          outputFileName: res.outputFileName,
          processedConfigSig: cfgSig,
        });
        outBlobs.push({ name: res.outputFileName, blob: res.blob });
      } catch (err: any) {
        updateItem(it.id, {
          status: 'error',
          errorMsg: err?.message || 'Erreur de traitement',
        });
      }
    }

    if (!cancelOperationRef.current) {
      if (outBlobs.length === 1) {
        const url = URL.createObjectURL(outBlobs[0].blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = outBlobs[0].name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        showNotice('success', `Fichier téléchargé : ${outBlobs[0].name}`);
      } else if (outBlobs.length > 1) {
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        outBlobs.forEach((f) => zip.file(f.name, f.blob));
        const content = await zip.generateAsync({ type: 'blob' }, (meta) => {
          setBatchProgress({
            current: outBlobs.length,
            total: outBlobs.length,
            status: `Création de l’archive ZIP (${Math.round(meta.percent)}%)…`,
            percent: Math.round(meta.percent),
          });
        });
        const url = URL.createObjectURL(content);
        const a = document.createElement('a');
        a.href = url;
        a.download = `penl_img_${selectedTool || 'export'}_${outBlobs.length}.zip`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        showNotice('success', `${outBlobs.length} images téléchargées en archive ZIP.`);
      }
    }

    setIsBatchProcessing(false);
    setBatchProgress({
      current: items.length,
      total: items.length,
      status: cancelOperationRef.current ? 'Annulé' : 'Terminé',
      percent: 100,
    });
  }, [items, isBatchProcessing, config, selectedTool, updateItem, showNotice]);

  // Global Cmd/Ctrl + Enter shortcut to run batch processing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        if (
          selectedTool &&
          selectedTool !== 'mockup' &&
          selectedTool !== 'privacy-blur' &&
          items.length > 0 &&
          !inspectedId &&
          !isLegalModalOpen &&
          !isBatchProcessing
        ) {
          e.preventDefault();
          handleProcessAll();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTool, items.length, inspectedId, isLegalModalOpen, isBatchProcessing, handleProcessAll]);

  const handleDownloadZip = async () => {
    const processedItems = items.filter((it) => it.processedBlob);
    if (processedItems.length === 0 || isBatchProcessing) return;

    setIsBatchProcessing(true);
    setBatchProgress({
      current: processedItems.length,
      total: processedItems.length,
      status: 'Compression de l’archive ZIP…',
      percent: 0,
    });
    await yieldToPaint();

    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      processedItems.forEach((it) => {
        const path = it.outputFileName || it.file.name;
        zip.file(path, it.processedBlob!);
      });

      const content = await zip.generateAsync({ type: 'blob' }, (meta) => {
        setBatchProgress({
          current: processedItems.length,
          total: processedItems.length,
          status: `Création de l’archive ZIP (${Math.round(meta.percent)}%)…`,
          percent: Math.round(meta.percent),
        });
      });

      const url = URL.createObjectURL(content);
      const a = document.createElement('a');
      a.href = url;
      a.download = `penl_img_${selectedTool || 'export'}_${processedItems.length}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showNotice('success', `Archive ZIP téléchargée (${processedItems.length} fichiers).`);
    } catch (err: any) {
      showNotice('error', 'Erreur lors de la génération du ZIP : ' + (err?.message || err));
    } finally {
      setIsBatchProcessing(false);
    }
  };

  const handleExportToLocalFolder = async () => {
    const processedItems = items.filter((it) => it.processedBlob);
    if (processedItems.length === 0) return;

    if (!('showDirectoryPicker' in window)) {
      showNotice(
        'warning',
        'Votre navigateur ne supporte pas l’écriture directe dans un dossier. Utilisez le bouton ZIP.'
      );
      return;
    }

    try {
      const dirHandle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
      for (const it of processedItems) {
        const relPath = it.outputFileName || it.file.name;
        const segments = relPath.split('/').filter(Boolean);
        const fileName = segments.pop()!;

        let currentDir = dirHandle;
        for (const seg of segments) {
          currentDir = await currentDir.getDirectoryHandle(seg, { create: true });
        }

        const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(it.processedBlob!);
        await writable.close();
      }
      showNotice(
        'success',
        `${processedItems.length} image${processedItems.length > 1 ? 's' : ''} enregistrée${processedItems.length > 1 ? 's' : ''} dans votre dossier local.`
      );
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        showNotice('error', 'Erreur lors de l’enregistrement : ' + (err?.message || err));
      }
    }
  };

  const handleVeolPanZoomChange = useCallback(
    async (item: ImageItem, idx: number, panX: number, panY: number, zoom: number, commit: boolean) => {
      const updatedItem: ImageItem = { ...item, panX, panY, zoom, customCrop: undefined };
      updateItem(item.id, { panX, panY, zoom, customCrop: undefined });
      if (commit) {
        await handleProcessSingle(updatedItem, idx);
      }
    },
    [updateItem, handleProcessSingle]
  );

  const handleCustomCropChange = useCallback(
    async (item: ImageItem, idx: number, customCrop: CustomCropBox | undefined, commit: boolean) => {
      const updatedItem: ImageItem = { ...item, customCrop };
      updateItem(item.id, { customCrop });
      if (commit) {
        await handleProcessSingle(updatedItem, idx);
      }
    },
    [updateItem, handleProcessSingle]
  );

  // Global Paste (Cmd+V / Ctrl+V) support
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const clipboardItems = e.clipboardData?.items;
      if (!clipboardItems) return;

      const pastedFiles: { file: File; relativePath: string }[] = [];
      for (let i = 0; i < clipboardItems.length; i++) {
        const ci = clipboardItems[i];
        if (ci.type.startsWith('image/')) {
          const f = ci.getAsFile();
          if (f) {
            const ext = f.type.split('/')[1] || 'png';
            const namedFile = new File([f], `clipboard_${Date.now()}.${ext}`, { type: f.type });
            pastedFiles.push({ file: namedFile, relativePath: namedFile.name });
          }
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        await ingestFiles(pastedFiles, 'resize-compress');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [ingestFiles]);

  const isVeolTool = selectedTool === 'veol-thumb' || selectedTool === 'veol-banner';
  const hasInteractiveCropCard =
    isVeolTool ||
    selectedTool === 'crop' ||
    (selectedTool === 'veol-article' && config.cropPreset !== 'none');
  const parsedCropAspectRatio: number | null = isVeolTool
    ? config.targetWidth / config.targetHeight
    : config.cropPreset !== 'none' && config.cropPreset !== 'custom'
    ? (() => {
        const [rw, rh] = config.cropPreset.split(':').map(Number);
        return rw / rh;
      })()
    : null;

  const activeToolMeta = ALL_TOOLS.find((t) => t.id === selectedTool) || null;
  const doneItems = items.filter((i) => i.status === 'done' && i.processedSize !== undefined);
  const totalOriginalOfDone = doneItems.reduce((acc, i) => acc + i.originalSize, 0);
  const totalProcessedBytes = doneItems.reduce((acc, i) => acc + (i.processedSize || 0), 0);
  const totalSavedPercent =
    totalOriginalOfDone > 0
      ? Math.round(((totalOriginalOfDone - totalProcessedBytes) / totalOriginalOfDone) * 100)
      : 0;

  const hasStaleItems = items.some(
    (it) =>
      it.status === 'done' &&
      Boolean(it.processedConfigSig) &&
      it.processedConfigSig !== currentConfigSig
  );

  const inspectedIndex = items.findIndex((i) => i.id === inspectedId);
  const inspectedItem = inspectedIndex >= 0 ? items[inspectedIndex] : null;
  const dropzoneCopy = getDropzoneCopyForTool(selectedTool, config);

  const handleNavigateInspector = useCallback(
    (delta: -1 | 1) => {
      if (items.length <= 1 || inspectedIndex < 0) return;
      const nextIdx = (inspectedIndex + delta + items.length) % items.length;
      setInspectedId(items[nextIdx].id);
    },
    [items, inspectedIndex]
  );

  const activeProgress: ActivityProgress = uploadProgress.active
    ? uploadProgress
    : isBatchProcessing
    ? {
        active: true,
        phase: 'processing',
        title:
          batchProgress.total > 1
            ? `Traitement de ${batchProgress.total} images…`
            : 'Traitement de l’image…',
        detail: batchProgress.status || 'Calcul local en cours…',
        current: batchProgress.current,
        total: batchProgress.total,
        percent:
          batchProgress.percent !== undefined
            ? batchProgress.percent
            : batchProgress.total > 0
            ? Math.round((batchProgress.current / batchProgress.total) * 100)
            : undefined,
      }
    : {
        active: false,
        phase: 'importing',
        title: '',
        detail: '',
        current: 0,
        total: 0,
      };

  const handleCancelActiveTask = () => {
    cancelOperationRef.current = true;
  };

  return (
    <div
      onDragEnter={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        dragDepthRef.current++;
        setIsDraggingOver(true);
      }}
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDragLeave={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setIsDraggingOver(false);
        }
      }}
      onDrop={handleDrop}
      className="min-h-screen flex flex-col bg-[#FAF8F5] text-stone-900 relative"
    >
      {/* Hidden File & Folder inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,.heic,.heif,.hif,.HEIC,.HEIF,.HIF,image/heic,image/heif,image/heic-sequence,image/heif-sequence"
        onChange={handleFileInputChange}
        className="hidden"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as any)}
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Global Drag & Drop Full-Screen Overlay */}
      {isDraggingOver && (
        <div className="fixed inset-0 z-50 pointer-events-none bg-stone-900/55 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="bg-white rounded-3xl border-2 border-dashed border-orange-500 shadow-2xl px-10 py-8 text-center max-w-md space-y-2.5">
            <div className="w-14 h-14 rounded-2xl bg-orange-600 text-white flex items-center justify-center mx-auto shadow-lg">
              <Upload className="w-7 h-7" />
            </div>
            <h2 className="font-display text-xl font-extrabold text-stone-900">
              Déposez vos images ici
            </h2>
            <p className="text-xs text-stone-600 leading-relaxed">
              {activeToolMeta
                ? `Ajout immédiat dans « ${activeToolMeta.title} »`
                : 'Ouverture automatique dans « Redimensionner & Compresser »'}
              <br />
              <span className="font-mono text-[11px] text-stone-400">
                HEIC/HEIF iPhone • JPG • PNG • WebP • SVG • Dossiers complets
              </span>
            </p>
          </div>
        </div>
      )}

      {/* Top Navigation Bar */}
      <HeaderNav
        selectedTool={selectedTool}
        itemsCount={items.length}
        onRequestSelectTool={handleRequestSelectTool}
      />

      {/* Global Inline Feedback Notice (shown on both Home Hub and tool workspaces) */}
      {notice && (
        <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 pt-4">
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
            className={`rounded-2xl border px-4 py-3 text-xs font-medium flex items-center justify-between gap-3 shadow-sm ${
              notice.kind === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : notice.kind === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-900'
                : notice.kind === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {notice.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : notice.kind === 'error' || notice.kind === 'warning' ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-blue-600 shrink-0" />
              )}
              <span>{notice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Fermer la notification"
              className="p-1 rounded-lg hover:bg-black/5 transition cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* VIEW 1: GOAL-ORIENTED HOME HUB */}
      {!selectedTool ? (
        <HomeHub onSelectTool={(id) => applyToolSelectionImmediate(id)} />
      ) : (
        /* VIEW 2: FOCUSED SINGLE-RESULT WORKSPACE */
        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 flex flex-col gap-5">
          {/* Top Breadcrumb + Tool Title + File Actions */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => handleRequestSelectTool(null)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-stone-200 hover:bg-stone-100 text-xs font-semibold text-stone-700 shadow-tactile transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Tous les outils
              </button>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-display text-2xl font-extrabold text-stone-900">
                  {activeToolMeta?.title}
                </h1>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-stone-200/80 text-stone-600">
                  {activeToolMeta?.badge}
                </span>
              </div>
            </div>

            {items.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-white border border-stone-200 hover:bg-stone-100 text-xs font-semibold text-stone-700 flex items-center gap-1.5 cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  Ajouter Images
                </button>
                {!isVeolTool && (
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-xl bg-white border border-stone-200 hover:bg-stone-100 text-xs font-semibold text-stone-700 flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderUp className="w-3.5 h-3.5" />
                    Ajouter Dossier
                  </button>
                )}
                <button
                  type="button"
                  onClick={purgeItemsFromMemory}
                  className="p-1.5 rounded-xl bg-white border border-stone-200 hover:bg-rose-50 hover:border-rose-200 text-stone-400 hover:text-rose-600 transition cursor-pointer"
                  title="Tout effacer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* FOCUSED COMMAND BAR */}
          <ToolControlBar
            selectedTool={selectedTool}
            config={config}
            items={items}
            isBatchProcessing={isBatchProcessing}
            batchStatus={batchProgress.status}
            hasStaleItems={hasStaleItems}
            avifSupported={avifSupported}
            checkerboardDark={checkerboardDark}
            liveEstimate={liveEstimate}
            onToggleCheckerboardDark={() => setCheckerboardDark((d) => !d)}
            onUpdateConfig={updateConfig}
            onProcessAll={handleProcessAll}
            onProcessAndDownload={handleProcessAndDownload}
            onVeolDownload={handleVeolDownload}
            onInspectFirst={() => items[0] && setInspectedId(items[0].id)}
          />

          {/* INLINE PROGRESS BAR FOR UPLOAD / DECODING / BATCH PROCESSING */}
          <ProgressBanner
            progress={activeProgress}
            variant="inline"
            onCancel={handleCancelActiveTask}
          />

          {/* UNIFIED SMART EXPORT BAR + TOOL CHAINING */}
          {selectedTool !== 'mockup' && selectedTool !== 'privacy-blur' && (
            <ExportBar
              selectedTool={selectedTool}
              doneItems={doneItems}
              totalProcessedBytes={totalProcessedBytes}
              totalSavedPercent={totalSavedPercent}
              copiedId={copiedId}
              onCopyClipboard={handleCopyClipboard}
              onDownloadZip={handleDownloadZip}
              onExportToLocalFolder={handleExportToLocalFolder}
              onChainToTool={handleChainCurrentItems}
            />
          )}

          {/* WORKSPACE BODY: SPECIALIZED STUDIO, EMPTY DROPZONE, OR IMAGE GRID */}
          {selectedTool === 'mockup' && items.length > 0 ? (
            <Suspense
              fallback={
                <div className="bg-white rounded-2xl border border-stone-200 p-12 flex items-center justify-center gap-2 text-xs text-stone-500">
                  <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
                  Chargement du studio Mockup…
                </div>
              }
            >
              <MockupStudio
                items={items}
                onChainFiles={handleChainFilesToTool}
                onNotify={showNotice}
              />
            </Suspense>
          ) : selectedTool === 'privacy-blur' && items.length > 0 ? (
            <Suspense
              fallback={
                <div className="bg-white rounded-2xl border border-stone-200 p-12 flex items-center justify-center gap-2 text-xs text-stone-500">
                  <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
                  Chargement de l’éditeur de floutage…
                </div>
              }
            >
              <PrivacyBlurEditor
                items={items}
                config={config}
                onUpdateConfig={updateConfig}
                onUpdateItem={updateItem}
                onChainFiles={handleChainFilesToTool}
                onNotify={showNotice}
              />
            </Suspense>
          ) : items.length === 0 ? (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer rounded-3xl border-2 border-dashed border-stone-300 bg-white/70 hover:bg-white hover:border-stone-400 shadow-tactile p-14 text-center transition-all flex flex-col items-center justify-center min-h-[300px]"
            >
              <div className="w-14 h-14 rounded-2xl bg-stone-900 text-white flex items-center justify-center mb-4 shadow-tactile">
                <ImagePlus className="w-6 h-6" />
              </div>
              <h2 className="font-display text-xl font-bold text-stone-900">
                {dropzoneCopy.title}
              </h2>
              <p className="text-xs text-stone-500 mt-1.5 max-w-lg leading-relaxed">
                {dropzoneCopy.subtitle}
              </p>

              <div
                className="flex flex-wrap items-center justify-center gap-3 mt-6"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold flex items-center gap-2 shadow-tactile transition cursor-pointer"
                >
                  <ImagePlus className="w-4 h-4" />
                  {dropzoneCopy.primaryBtn}
                </button>
                {!isVeolTool && (
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="px-4 py-2.5 rounded-xl bg-white hover:bg-stone-100 text-stone-800 border border-stone-300 text-xs font-semibold flex items-center gap-2 shadow-tactile transition cursor-pointer"
                  >
                    <FolderUp className="w-4 h-4 text-orange-600" />
                    Importer un dossier entier
                  </button>
                )}
              </div>
            </div>
          ) : (
            <ImageGrid
              items={items}
              selectedTool={selectedTool}
              config={config}
              currentConfigSig={currentConfigSig}
              isVeolTool={isVeolTool}
              hasInteractiveCropCard={hasInteractiveCropCard}
              parsedCropAspectRatio={parsedCropAspectRatio}
              checkerboardDark={checkerboardDark}
              copiedId={copiedId}
              onInspect={(id) => setInspectedId(id)}
              onProcessSingle={handleProcessSingle}
              onCopyClipboard={handleCopyClipboard}
              onRemoveItem={removeItem}
              onVeolPanZoomChange={handleVeolPanZoomChange}
              onCustomCropChange={handleCustomCropChange}
            />
          )}
        </main>
      )}

      {/* Shared Footer */}
      <footer className="max-w-6xl w-full mx-auto px-4 sm:px-6 mt-auto pt-6 pb-8">
        <div className="pt-6 border-t border-stone-200/80 flex flex-wrap items-center justify-between gap-4 text-xs text-stone-500 font-mono">
          <span>Penl.img</span>
          <button
            type="button"
            onClick={() => setIsLegalModalOpen(true)}
            className="hover:text-stone-900 underline underline-offset-2 transition cursor-pointer"
          >
            Mentions légales &amp; Confidentialité
          </button>
        </div>
      </footer>

      {/* Interactive Inspector Modal (lazy-loaded on demand) */}
      {inspectedItem && (
        <Suspense fallback={null}>
          <InspectorModal
            item={inspectedItem}
            itemIndex={inspectedIndex >= 0 ? inspectedIndex : 0}
            totalItems={items.length}
            onNavigate={handleNavigateInspector}
            config={config}
            activeToolId={selectedTool || undefined}
            onClose={() => setInspectedId(null)}
            onUpdateConfig={updateConfig}
            onUpdateItem={updateItem}
            onProcessSingle={handleProcessSingle}
            onCopyClipboard={handleCopyClipboard}
            copiedId={copiedId}
          />
        </Suspense>
      )}

      {/* Safe Switch Tool / Chain Dialog */}
      <SwitchToolDialog
        pendingTool={pendingSwitchTool}
        itemsCount={items.length}
        hasProcessed={doneItems.length > 0}
        onTransfer={() => {
          const target = pendingSwitchTool;
          setPendingSwitchTool(undefined);
          if (target) handleChainCurrentItems(target);
        }}
        onResetAndSwitch={() => {
          const target = pendingSwitchTool;
          setPendingSwitchTool(undefined);
          applyToolSelectionImmediate(target ?? null);
        }}
        onCancel={() => setPendingSwitchTool(undefined)}
      />

      {/* Legal & Privacy Modal (lazy-loaded on demand) */}
      {isLegalModalOpen && (
        <Suspense fallback={null}>
          <LegalModal
            isOpen={isLegalModalOpen}
            onClose={() => setIsLegalModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Floating Progress Notification when on Home Hub */}
      {!selectedTool && <ProgressBanner progress={activeProgress} variant="floating" />}
    </div>
  );
}

function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fallback = window.setTimeout(done, 32);
    requestAnimationFrame(() => {
      window.setTimeout(() => {
        window.clearTimeout(fallback);
        done();
      }, 0);
    });
  });
}

function getImageDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = url;
  });
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

export default App;
