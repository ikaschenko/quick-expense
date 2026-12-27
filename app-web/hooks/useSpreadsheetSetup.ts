import { useState } from "react";
import { useConfig } from "../contexts/ConfigContext";
import { googleSheetsService } from "../services/googleSheets";
import { openSpreadsheetPicker } from "../services/googlePicker";
import { trackEvent } from "../services/analytics";
import { AppError, HeaderDetails, SetupReport } from "../types/expense";
import { parseSpreadsheetUrl } from "../utils/spreadsheet";

export interface SpreadsheetSetup {
  error: string | null;
  needsDriveAccess: boolean;
  success: string | null;
  setupReport: SetupReport | null;
  headerDetails: HeaderDetails | null;
  candidateSpreadsheetId: string | null;
  templateCopyUrl: string | null;
  showMappingEditor: boolean;
  setShowMappingEditor: (open: boolean) => void;
  newSheetName: string;
  setNewSheetName: (name: string) => void;
  isSaving: boolean;
  isPicking: boolean;
  isCreating: boolean;
  busy: boolean;
  resetBanners: () => void;
  onPickFromDrive: () => Promise<void>;
  onCreateSpreadsheet: () => Promise<void>;
  /** Re-runs validation for the sheet picked in this session (used after a mapping save). */
  resaveCurrentSpreadsheet: () => Promise<void>;
  /** Path that just succeeded in this session; drives the one-time onboarding tour. Never persisted. */
  completedPath: "new_sheet" | "existing_sheet" | null;
}

export function useSpreadsheetSetup(): SpreadsheetSetup {
  const { saveConfig } = useConfig();
  const [spreadsheetUrl, setSpreadsheetUrl] = useState("");
  const [candidateSpreadsheetId, setCandidateSpreadsheetId] = useState<string | null>(null);
  const [failure, setError] = useState<AppError | Error | null>(null);
  const error = failure?.message ?? null;
  const needsDriveAccess = (failure as AppError | null)?.code === "DRIVE_ACCESS_MISSING";
  const [success, setSuccess] = useState<string | null>(null);
  const [setupReport, setSetupReport] = useState<SetupReport | null>(null);
  const [headerDetails, setHeaderDetails] = useState<HeaderDetails | null>(null);
  const [templateCopyUrl, setTemplateCopyUrl] = useState<string | null>(null);
  const [showMappingEditor, setShowMappingEditor] = useState(false);
  const [newSheetName, setNewSheetName] = useState("Quick Expense — My Expenses");
  const [isSaving, setIsSaving] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [completedPath, setCompletedPath] = useState<SpreadsheetSetup["completedPath"]>(null);

  const resetBanners = (): void => {
    setError(null);
    setSuccess(null);
    setSetupReport(null);
    setHeaderDetails(null);
    setTemplateCopyUrl(null);
  };

  const saveSpreadsheet = async (url: string): Promise<void> => {
    setCandidateSpreadsheetId(parseSpreadsheetUrl(url));
    setError(null);
    setHeaderDetails(null);
    setSuccess(null);
    setSetupReport(null);
    setIsSaving(true);

    try {
      const { config: nextConfig, setupReport: report } = await googleSheetsService.saveConfig(url);
      saveConfig(nextConfig);
      setSetupReport(report);
      setShowMappingEditor(false);
      setSuccess("Spreadsheet is configured and validated.");
      setCompletedPath("existing_sheet");
      trackEvent("setup_saved");
      trackEvent("setup_completed", { method: "existing_sheet" });
    } catch (saveError) {
      trackEvent("setup_failed", { method: "existing_sheet", stage: "connect", error_kind: saveError instanceof AppError ? saveError.kind : "unexpected" });
      setError(saveError as Error);
      if (saveError instanceof AppError && saveError.headerDetails) {
        setHeaderDetails(saveError.headerDetails);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const onPickFromDrive = async (): Promise<void> => {
    setError(null);
    setSuccess(null);
    setIsPicking(true);

    try {
      const { accessToken, apiKey, appId } = await googleSheetsService.getPickerConfig();
      const result = await openSpreadsheetPicker(accessToken, apiKey, appId);
      if (!result) return;

      setSpreadsheetUrl(result.spreadsheetUrl);
      await saveSpreadsheet(result.spreadsheetUrl);
    } catch (pickError) {
      trackEvent("setup_failed", { method: "existing_sheet", stage: "picker", error_kind: pickError instanceof AppError ? pickError.kind : "unexpected" });
      setError(pickError as Error);
    } finally {
      setIsPicking(false);
    }
  };

  const onCreateSpreadsheet = async (): Promise<void> => {
    setError(null);
    setSuccess(null);
    setSetupReport(null);
    setTemplateCopyUrl(null);
    setIsCreating(true);
    try {
      const name = newSheetName.trim() || undefined;
      const { config: nextConfig, setupReport: report } = await googleSheetsService.createSpreadsheet(name);
      saveConfig(nextConfig);
      setSetupReport(report);
      setSuccess("Your spreadsheet has been created and is ready to use.");
      setCompletedPath("new_sheet");
      trackEvent("setup_created");
      trackEvent("setup_completed", { method: "new_sheet" });
    } catch (createError) {
      trackEvent("setup_failed", { method: "new_sheet", stage: "create", error_kind: createError instanceof AppError ? createError.kind : "unexpected" });
      const err = createError as AppError;
      setError(err);
      if (err.templateCopyFailed && err.templateUrl) {
        setTemplateCopyUrl(err.templateUrl);
      }
    } finally {
      setIsCreating(false);
    }
  };

  return {
    error,
    needsDriveAccess,
    success,
    setupReport,
    headerDetails,
    candidateSpreadsheetId,
    templateCopyUrl,
    showMappingEditor,
    setShowMappingEditor,
    newSheetName,
    setNewSheetName,
    isSaving,
    isPicking,
    isCreating,
    busy: isSaving || isPicking,
    resetBanners,
    onPickFromDrive,
    onCreateSpreadsheet,
    resaveCurrentSpreadsheet: () => saveSpreadsheet(spreadsheetUrl.trim()),
    completedPath,
  };
}
