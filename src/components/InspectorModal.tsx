import React, { useEffect, useRef, useState } from 'react';
import { ImageItem, PipelineConfig, CustomCropBox } from '../types';
import { formatBytes } from '../utils/fileExtractor';
import { parseImageExif, ExifInfo } from '../utils/exifAndDpi';
import {
  X,
  Pipette,
  Crop,
  SlidersHorizontal,
  Download,
  RotateCcw,
  Sparkles,
  Check,
  GripHorizontal,
  Copy,
  ChevronLeft,
  ChevronRight,
  Sun,
  Moon,
  Info,
  MapPin,
  ShieldCheck,
  Camera,
} from 'lucide-react';

interface InspectorModalProps {
  item: ImageItem | null;
  itemIndex?: number;
  totalItems?: number;
  onNavigate?: (delta: -1 | 1) => void;
  config: PipelineConfig;
  activeToolId?: string;
  onClose: () => void;
  onUpdateConfig: (partial: Partial<PipelineConfig>) => void;
  onUpdateItem: (id: string, partial: Partial<ImageItem>) => void;
  onProcessSingle: (
    item: ImageItem,
    idx?: number,
    overrideConfig?: PipelineConfig
  ) => Promise<void>;
  onCopyClipboard: (item: ImageItem) => Promise<void>;
  copiedId: string | null;
}

export const InspectorModal: React.FC<InspectorModalProps> = ({
  item,
  itemIndex = 0,
  totalItems = 1,
  onNavigate,
  config,
  activeToolId,
  onClose,
  onUpdateConfig,
  onUpdateItem,
  onProcessSingle,
  onCopyClipboard,
  copiedId,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<'compare' | 'pick-color' | 'crop' | 'exif'>('compare');
  const [splitPercent, setSplitPercent] = useState(50);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [darkBg, setDarkBg] = useState(activeToolId === 'logo-white');
  const [originalExif, setOriginalExif] = useState<ExifInfo | null>(null);
  const [processedExif, setProcessedExif] = useState<ExifInfo | null>(null);

  const [isDrawingCrop, setIsDrawingCrop] = useState(false);
  const [cropStart, setCropStart] = useState<{ x: number; y: number } | null>(null);
  const [draftCrop, setDraftCrop] = useState<CustomCropBox | null>(null);

  useEffect(() => {
    setDarkBg(activeToolId === 'logo-white');
  }, [activeToolId]);

  // Parse EXIF / GPS locally in browser memory whenever inspected item or output changes
  useEffect(() => {
    if (!item) {
      setOriginalExif(null);
      setProcessedExif(null);
      return;
    }
    let cancelled = false;
    parseImageExif(item.file).then((info) => {
      if (!cancelled) setOriginalExif(info);
    });
    if (item.processedBlob) {
      parseImageExif(item.processedBlob).then((info) => {
        if (!cancelled) setProcessedExif(info);
      });
    } else {
      setProcessedExif(null);
    }
    return () => {
      cancelled = true;
    };
  }, [item?.id, item?.file, item?.processedBlob]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (item) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setDraftCrop(item.customCrop || { x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
      if (activeToolId === 'crop' && !item.processedUrl) {
        setMode('crop');
      } else if (
        (activeToolId === 'remove-bg' || activeToolId === 'logo-white') &&
        !item.processedUrl
      ) {
        setMode('pick-color');
      } else {
        setMode('compare');
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [item?.id, activeToolId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback for browsers without closedBy support
    const handleLightDismissFallback = (event: MouseEvent) => {
      if ('closedBy' in HTMLDialogElement.prototype) return;
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isDialogContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!isDialogContent) {
        dialog.close();
      }
    };
    dialog.addEventListener('click', handleLightDismissFallback);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('click', handleLightDismissFallback);
    };
  }, [onClose]);

  // Keyboard navigation between images in batch (when split slider isn't focused)
  useEffect(() => {
    if (!item || !onNavigate || totalItems <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement === handleRef.current) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onNavigate(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onNavigate(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onNavigate, totalItems]);

  if (!item) return null;

  const handleImageClickForColor = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (mode !== 'pick-color' || !imgRef.current) return;
    const img = imgRef.current;
    const rect = img.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    const scaleX = img.naturalWidth / rect.width;
    const scaleY = img.naturalHeight / rect.height;
    const px = Math.min(img.naturalWidth - 1, Math.max(0, Math.floor(clickX * scaleX)));
    const py = Math.min(img.naturalHeight - 1, Math.max(0, Math.floor(clickY * scaleY)));

    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

    const updatedItem: ImageItem = { ...item, pickedColorHex: hex };
    const nextCfg: PipelineConfig =
      activeToolId === 'logo-white'
        ? { ...config, colorKeyHex: hex }
        : { ...config, bgRemoveMode: 'color-key', colorKeyHex: hex };

    onUpdateItem(item.id, { pickedColorHex: hex });
    onUpdateConfig(
      activeToolId === 'logo-white'
        ? { colorKeyHex: hex }
        : { bgRemoveMode: 'color-key', colorKeyHex: hex }
    );
    setMode('compare');
    // Immediately reprocess so the user sees the result right away!
    await onProcessSingle(updatedItem, itemIndex, nextCfg);
  };

  // Pointer capture for Before/After comparison slider
  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingSplit(true);
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !splitContainerRef.current) return;
    const rect = splitContainerRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(0, Math.min(100, relX)));
  };

  const handleSplitLostCapture = () => {
    setIsDraggingSplit(false);
  };

  const handleSplitKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      setSplitPercent((p) => Math.max(0, p - 5));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      setSplitPercent((p) => Math.min(100, p + 5));
    }
  };

  // Custom Crop box pointer handlers
  const handleCropPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'crop' || e.button !== 0 || !splitContainerRef.current) return;
    const rect = splitContainerRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setCropStart({ x: nx, y: ny });
    setDraftCrop({ x: nx, y: ny, width: 0.02, height: 0.02 });
    setIsDrawingCrop(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawingCrop || !cropStart || !splitContainerRef.current) return;
    const rect = splitContainerRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

    const x = Math.min(cropStart.x, nx);
    const y = Math.min(cropStart.y, ny);
    const width = Math.max(0.05, Math.abs(nx - cropStart.x));
    const height = Math.max(0.05, Math.abs(ny - cropStart.y));
    setDraftCrop({ x, y, width, height });
  };

  const handleCropPointerUp = () => {
    setIsDrawingCrop(false);
  };

  const applyCustomCrop = async () => {
    if (!draftCrop) return;
    const updatedItem: ImageItem = { ...item, customCrop: draftCrop };
    const nextCfg: PipelineConfig = { ...config, cropPreset: 'custom' };
    onUpdateItem(item.id, { customCrop: draftCrop });
    onUpdateConfig({ cropPreset: 'custom' });
    setMode('compare');
    // Immediately reprocess so the user sees the cropped output right away!
    await onProcessSingle(updatedItem, itemIndex, nextCfg);
  };

  const savingsPercent =
    item.processedSize && item.originalSize
      ? Math.round(((item.originalSize - item.processedSize) / item.originalSize) * 100)
      : null;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby="inspectorDialogTitle"
      className="m-auto w-[94vw] max-w-5xl rounded-3xl bg-white text-stone-900 border border-stone-200 shadow-2xl p-0 overflow-hidden"
    >
      <div className="flex flex-col h-[86vh]">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-stone-200 bg-[#FAF8F5]">
          <div className="flex items-center gap-2 min-w-0">
            {totalItems > 1 && onNavigate && (
              <div className="inline-flex items-center gap-1 mr-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigate(-1)}
                  className="p-1.5 rounded-lg bg-white border border-stone-200 hover:bg-stone-100 text-stone-700 transition cursor-pointer"
                  aria-label="Image précédente"
                  title="Image précédente (←)"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="font-mono text-[11px] font-semibold text-stone-500 px-1 tabular-nums">
                  {itemIndex + 1}/{totalItems}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate(1)}
                  className="p-1.5 rounded-lg bg-white border border-stone-200 hover:bg-stone-100 text-stone-700 transition cursor-pointer"
                  aria-label="Image suivante"
                  title="Image suivante (→)"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <h2
              id="inspectorDialogTitle"
              className="text-sm font-bold text-stone-900 flex items-center gap-2 flex-wrap min-w-0"
            >
              <span className="font-mono text-xs bg-stone-200/80 px-2.5 py-1 rounded-lg text-stone-800 truncate max-w-[240px]">
                {item.relativePath}
              </span>
              <span className="font-mono text-xs text-stone-500">
                {item.originalWidth}×{item.originalHeight}px • {formatBytes(item.originalSize)}
              </span>
              {item.processedSize && (
                <span
                  className={`font-mono text-xs px-2.5 py-1 rounded-lg border font-semibold ${
                    savingsPercent !== null && savingsPercent < 0
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  }`}
                >
                  → {item.processedWidth}×{item.processedHeight}px • {formatBytes(item.processedSize)}{' '}
                  {savingsPercent !== null && savingsPercent !== 0
                    ? savingsPercent > 0
                      ? `(-${savingsPercent}%)`
                      : `(+${Math.abs(savingsPercent)}%)`
                    : ''}
                </span>
              )}
            </h2>
          </div>

          {/* Mode Switcher */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMode('compare')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition border cursor-pointer ${
                mode === 'compare'
                  ? 'bg-stone-900 text-white border-stone-900 shadow-sm'
                  : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-100'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Avant / Après
            </button>

            <button
              type="button"
              onClick={() => setMode('pick-color')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition border cursor-pointer ${
                mode === 'pick-color'
                  ? 'bg-amber-400 text-stone-950 border-amber-500 shadow-sm'
                  : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-100'
              }`}
              title="Cliquez sur une couleur de l'image pour supprimer le fond correspondant"
            >
              <Pipette className="w-3.5 h-3.5" />
              Pipette
            </button>

            <button
              type="button"
              onClick={() => setMode('crop')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition border cursor-pointer ${
                mode === 'crop'
                  ? 'bg-orange-500 text-white border-orange-600 shadow-sm'
                  : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-100'
              }`}
            >
              <Crop className="w-3.5 h-3.5" />
              Crop
            </button>

            <button
              type="button"
              onClick={() => setMode('exif')}
              className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition border cursor-pointer ${
                mode === 'exif'
                  ? 'bg-stone-900 text-white border-stone-900 shadow-sm'
                  : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-100'
              }`}
              title="Inspecter les métadonnées EXIF, appareil et localisation GPS"
            >
              <Info className="w-3.5 h-3.5" />
              EXIF / GPS
              {originalExif?.gps && (!processedExif || processedExif.gps) && (
                <span
                  className="w-2 h-2 rounded-full bg-amber-500"
                  title="Coordonnées GPS détectées dans l'image originale"
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => setDarkBg((d) => !d)}
              className="p-1.5 rounded-xl bg-white text-stone-700 border border-stone-200 hover:bg-stone-100 transition cursor-pointer"
              title={darkBg ? 'Passer sur damier clair' : 'Passer sur damier sombre'}
              aria-label="Basculer le damier clair/sombre"
            >
              {darkBg ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-stone-600" />}
            </button>

            <button
              type="button"
              onClick={() => onProcessSingle(item, itemIndex)}
              disabled={item.status === 'processing'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-orange-50 text-orange-700 border border-orange-200 hover:bg-orange-100 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {item.status === 'processing' ? 'Calcul…' : 'Actualiser'}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-stone-500 hover:text-stone-900 hover:bg-stone-200/60 transition cursor-pointer"
              aria-label="Fermer l'inspecteur"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Instruction Banner */}
        {mode === 'pick-color' && (
          <div className="bg-amber-50 border-b border-amber-200 px-6 py-2.5 text-xs text-amber-900 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Pipette className="w-4 h-4 text-amber-700" />
              <span>
                <strong>Pipette active :</strong> Cliquez sur l’arrière-plan de l’image pour prélever et effacer la couleur instantanément.
              </span>
            </span>
            <button
              type="button"
              onClick={() => setMode('compare')}
              className="font-semibold underline hover:text-stone-950 cursor-pointer"
            >
              Terminé
            </button>
          </div>
        )}

        {mode === 'crop' && (
          <div className="bg-orange-50 border-b border-orange-200 px-6 py-2.5 text-xs text-orange-950 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Crop className="w-4 h-4 text-orange-600" />
              <span>
                <strong>Recadrage sur-mesure :</strong> Tracez un rectangle à la souris puis cliquez sur Valider.
              </span>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const updatedItem = { ...item, customCrop: undefined };
                  const nextCfg: PipelineConfig = { ...config, cropPreset: 'none' };
                  onUpdateItem(item.id, { customCrop: undefined });
                  onUpdateConfig({ cropPreset: 'none' });
                  setMode('compare');
                  await onProcessSingle(updatedItem, itemIndex, nextCfg);
                }}
                className="px-2.5 py-1 rounded-lg bg-white border border-stone-300 text-stone-700 hover:bg-stone-100 flex items-center gap-1 font-medium cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> Réinitialiser
              </button>
              <button
                type="button"
                onClick={applyCustomCrop}
                className="px-3 py-1 rounded-lg bg-stone-900 text-white font-semibold hover:bg-stone-800 flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" /> Valider ce recadrage
              </button>
            </div>
          </div>
        )}

        {/* Main Viewport */}
        {mode === 'exif' ? (
          <div className="flex-1 overflow-y-auto p-6 bg-[#FAF8F5] space-y-5">
            {/* Privacy / GPS status banner */}
            {originalExif?.gps && (!processedExif || processedExif.gps) ? (
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-amber-950 font-semibold text-sm">
                    <MapPin className="w-4 h-4 text-amber-600" />
                    Coordonnées GPS détectées dans le fichier
                  </div>
                  <p className="font-mono text-xs text-amber-900">
                    {originalExif.gps.latitudeFormatted}, {originalExif.gps.longitudeFormatted}{' '}
                    <span className="text-amber-700">
                      ({originalExif.gps.latitude.toFixed(5)}, {originalExif.gps.longitude.toFixed(5)})
                    </span>
                    {originalExif.gps.altitudeMeters !== undefined && (
                      <span> • Alt. {originalExif.gps.altitudeMeters} m</span>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={item.status === 'processing'}
                  onClick={async () => {
                    const nextCfg: PipelineConfig = { ...config, stripMetadata: true };
                    onUpdateConfig({ stripMetadata: true });
                    await onProcessSingle(item, itemIndex, nextCfg);
                  }}
                  className="px-4 py-2 rounded-xl bg-stone-900 hover:bg-orange-600 text-white text-xs font-semibold transition cursor-pointer shrink-0 disabled:opacity-50"
                >
                  Supprimer EXIF &amp; GPS et retraiter
                </button>
              </div>
            ) : processedExif && !processedExif.hasExif ? (
              <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 flex items-center gap-2.5 text-emerald-950 text-xs sm:text-sm font-medium">
                <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>
                  Sortie nettoyée — aucune métadonnée EXIF ni coordonnée GPS dans le fichier exporté.
                </span>
              </div>
            ) : null}

            {/* Original vs Output summary */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white rounded-2xl border border-stone-200 p-4 space-y-2">
                <div className="font-mono text-[11px] font-bold uppercase tracking-wider text-stone-400">
                  Fichier original
                </div>
                <div className="text-sm font-semibold text-stone-900">
                  {originalExif?.hasExif
                    ? 'Métadonnées EXIF présentes'
                    : 'Aucune métadonnée EXIF détectée'}
                </div>
                <div className="font-mono text-xs text-stone-500">
                  {originalExif?.format || '—'} • {item.originalWidth}×{item.originalHeight} px •{' '}
                  {formatBytes(item.originalSize)}
                  {originalExif?.dpiX ? ` • ${originalExif.dpiX} ppp` : ''}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-stone-200 p-4 space-y-2">
                <div className="font-mono text-[11px] font-bold uppercase tracking-wider text-stone-400">
                  Fichier exporté
                </div>
                {processedExif ? (
                  <>
                    <div className="text-sm font-semibold text-stone-900">
                      {processedExif.hasExif
                        ? 'Métadonnées EXIF conservées'
                        : 'Nettoyé (0 EXIF / 0 GPS)'}
                    </div>
                    <div className="font-mono text-xs text-stone-500">
                      {processedExif.format} • {item.processedWidth}×{item.processedHeight} px •{' '}
                      {formatBytes(item.processedSize || 0)}
                      {processedExif.dpiX ? ` • ${processedExif.dpiX} ppp` : ''}
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-stone-500">
                    Pas encore généré. Cliquez sur « Actualiser » pour vérifier le fichier de sortie.
                  </div>
                )}
              </div>
            </div>

            {/* Detailed metadata grid */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 space-y-4">
              <div className="flex items-center gap-2 text-sm font-bold text-stone-900">
                <Camera className="w-4 h-4 text-orange-600" />
                Détails techniques lus en local (original)
              </div>

              {originalExif?.hasExif ? (
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  {[
                    {
                      label: 'Appareil / Marque',
                      value: [originalExif.make, originalExif.model].filter(Boolean).join(' '),
                    },
                    { label: 'Objectif', value: originalExif.lensModel },
                    { label: 'Date de prise de vue', value: originalExif.dateTime },
                    { label: 'Exposition', value: originalExif.exposureTime },
                    { label: 'Ouverture', value: originalExif.fNumber },
                    { label: 'Sensibilité ISO', value: originalExif.iso ? `ISO ${originalExif.iso}` : undefined },
                    { label: 'Focale', value: originalExif.focalLength },
                    { label: 'Orientation EXIF', value: originalExif.orientationLabel },
                    {
                      label: 'Résolution (DPI)',
                      value: originalExif.dpiX ? `${originalExif.dpiX} × ${originalExif.dpiY || originalExif.dpiX} ppp` : undefined,
                    },
                    { label: 'Logiciel', value: originalExif.software },
                    { label: 'Auteur', value: originalExif.artist },
                    { label: 'Copyright', value: originalExif.copyright },
                    {
                      label: 'GPS',
                      value: originalExif.gps
                        ? `${originalExif.gps.latitudeFormatted}, ${originalExif.gps.longitudeFormatted}`
                        : 'Absent',
                    },
                  ]
                    .filter((row) => Boolean(row.value))
                    .map((row) => (
                      <div
                        key={row.label}
                        className="rounded-xl bg-[#FAF8F5] border border-stone-200/80 px-3.5 py-2.5"
                      >
                        <dt className="font-mono text-[10px] uppercase tracking-wider text-stone-400">
                          {row.label}
                        </dt>
                        <dd className="font-mono text-xs font-semibold text-stone-800 mt-0.5 break-words">
                          {row.value}
                        </dd>
                      </div>
                    ))}
                </dl>
              ) : (
                <p className="text-xs text-stone-500">
                  Ce fichier ne contient aucun segment EXIF lisible (cas courant pour les PNG, WebP, SVG, captures d’écran ou photos déjà nettoyées).
                </p>
              )}
            </div>
          </div>
        ) : (
        <div
          className={`flex-1 relative flex items-center justify-center p-6 ${
            darkBg ? 'bg-checkerboard-dark' : 'bg-checkerboard-light'
          } overflow-hidden select-none`}
        >
          <div
            ref={splitContainerRef}
            onPointerDown={mode === 'crop' ? handleCropPointerDown : undefined}
            onPointerMove={mode === 'crop' ? handleCropPointerMove : undefined}
            onPointerUp={mode === 'crop' ? handleCropPointerUp : undefined}
            className={`relative max-h-full max-w-full inline-flex items-center justify-center shadow-xl rounded-xl overflow-hidden border border-stone-300 ${
              darkBg ? 'bg-checkerboard-dark' : 'bg-checkerboard-light'
            } ${mode === 'pick-color' || mode === 'crop' ? 'cursor-crosshair' : ''}`}
          >
            <img
              ref={imgRef}
              src={mode === 'compare' && item.processedUrl ? item.processedUrl : item.originalUrl}
              alt={item.file.name}
              onClick={handleImageClickForColor}
              draggable={false}
              className="max-h-[64vh] max-w-[85vw] w-auto h-auto object-contain block"
            />

            {mode === 'compare' && item.processedUrl && (
              <>
                <div
                  className="absolute inset-0 overflow-hidden pointer-events-none"
                  style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
                >
                  <img
                    src={item.originalUrl}
                    alt="Original"
                    draggable={false}
                    className="w-full h-full object-contain block"
                  />
                </div>

                <span className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-white/90 backdrop-blur text-[11px] font-mono font-semibold text-stone-800 pointer-events-none border border-stone-300 shadow-sm">
                  AVANT
                </span>
                <span className="absolute top-3 right-3 px-2.5 py-1 rounded-lg bg-stone-900/90 backdrop-blur text-[11px] font-mono font-semibold text-white pointer-events-none shadow-sm">
                  APRÈS
                </span>

                <div
                  ref={handleRef}
                  tabIndex={0}
                  aria-label="Curseur de comparaison avant/après (utilisez les flèches gauche et droite)"
                  onPointerDown={handleSplitPointerDown}
                  onPointerMove={handleSplitPointerMove}
                  onLostPointerCapture={handleSplitLostCapture}
                  onKeyDown={handleSplitKeyDown}
                  style={{ left: `${splitPercent}%` }}
                  className={`drag-handle absolute top-0 bottom-0 -ml-4 w-8 flex items-center justify-center group focus:outline-none ${
                    isDraggingSplit ? 'dragging' : ''
                  }`}
                >
                  <div className="w-0.5 h-full bg-stone-900 shadow-[0_0_8px_rgba(255,255,255,0.9)]" />
                  <div className="absolute w-8 h-8 rounded-full bg-stone-900 text-white border-2 border-white shadow-lg flex items-center justify-center group-hover:scale-110 transition-transform">
                    <GripHorizontal className="w-4 h-4 rotate-90" />
                  </div>
                </div>
              </>
            )}

            {mode === 'crop' && draftCrop && (
              <div
                className="absolute border-2 border-orange-500 bg-orange-500/15 pointer-events-none shadow-[0_0_0_9999px_rgba(28,25,23,0.55)]"
                style={{
                  left: `${draftCrop.x * 100}%`,
                  top: `${draftCrop.y * 100}%`,
                  width: `${draftCrop.width * 100}%`,
                  height: `${draftCrop.height * 100}%`,
                }}
              />
            )}
          </div>
        </div>
        )}

        {/* Footer Bar */}
        <div className="px-6 py-3.5 bg-[#FAF8F5] border-t border-stone-200 flex flex-wrap items-center justify-between gap-3 text-xs text-stone-500">
          <span className="font-mono text-[11px]">
            PENL.IMG LOCAL ENGINE • {totalItems > 1 ? 'FLÈCHES ← / → POUR NAVIGUER' : 'ZÉRO TRANSFERT RÉSEAU'}
          </span>
          {item.processedUrl && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onCopyClipboard(item)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-stone-300 hover:bg-stone-100 text-stone-800 font-semibold transition cursor-pointer"
              >
                {copiedId === item.id ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-600" />
                    Copié
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    Copier l’image
                  </>
                )}
              </button>
              <a
                href={item.processedUrl}
                download={item.outputFileName || item.file.name}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold transition shadow-sm"
              >
                <Download className="w-4 h-4" />
                Télécharger ce fichier
              </a>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
};
