import { HapticPressable as Pressable } from "../../components/HapticPressable";
import { useState } from "react";
import { ActivityIndicator, Alert, Linking, Switch, View } from "react-native";
import { ArrowLeft, BellRing, ChevronRight, Clock3 as ClockIcon, Info, Languages, LogOut, Mail, Phone, Shield, Trash2, UserRound, UserRoundX, type LucideIcon } from "lucide-react-native";
import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import { router } from "expo-router";
import { displayPhone, isTerminal } from "@famcall/core";
import { ErrorBanner, Label, Page, useTheme } from "../../components/ui";
import { useCalling } from "../../state/Calling";
import { errorMessage } from "../../services/errors";
import { enableMissedAlerts, useMissedAlertsSupported } from "../../services/missedAlertRegistration";
import { useSession } from "../../state/Session";
import { useCallReadiness } from "../../state/CallReadiness";
import { t } from "../../i18n";
import { useLanguage } from "../../state/Language";
import { languageName } from "../../i18n/languages";
import { usePresenceSettings } from "../../state/Presence";

function SettingsRow({ title, icon: Icon, detail, danger = false, busy = false, disabled = false, testID, onPress }: {
  title: string;
  icon: LucideIcon;
  detail?: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  const c = useTheme();
  const color = danger ? c.danger : c.text;
  return <Pressable
    haptic={danger ? "medium" : "selection"}
    testID={testID}
    accessibilityRole="button"
    accessibilityLabel={detail ? title + ", " + detail : title}
    accessibilityState={{ disabled: disabled || busy, busy }}
    disabled={disabled || busy}
    onPress={onPress}
    style={({ pressed }) => ({
      minHeight: 68,
      paddingHorizontal: 16,
      paddingVertical: 18,
      flexDirection: "row",
      alignItems: "center",
      gap: 14,
      borderBottomWidth: 1,
      borderBottomColor: c.line,
      opacity: disabled ? 0.5 : pressed ? 0.6 : 1,
    })}
  >
    <Icon size={24} color={color} />
    <View style={{ flex: 1, gap: 2 }}>
      <Label style={{ fontSize: 18, fontWeight: "500", color }}>{title}</Label>
      {detail && <Label muted style={{ fontSize: 14, lineHeight: 22 }}>{detail}</Label>}
    </View>
    {busy ? <ActivityIndicator color={color} /> : <ChevronRight size={20} color={danger ? c.danger : c.muted} />}
  </Pressable>;
}

export default function Settings() {
  const { language, preference } = useLanguage();
  const c = useTheme();
  const { user } = useSession();
  const missedAlertsSupported = useMissedAlertsSupported(user?.uid);
  const { canCall } = useCallReadiness();
  const { call, logOut } = useCalling();
  const [loggingOut, setLoggingOut] = useState(false);
  const [enablingAlerts, setEnablingAlerts] = useState(false);
  const presence = usePresenceSettings();
  const [savingPresence, setSavingPresence] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const inCall = !!call && !isTerminal(call.status);
  const version = (nativeApplicationVersion ?? "—") +
    (nativeBuildVersion ? ` (${nativeBuildVersion})` : "");
  async function handleLogOut() {
    if (loggingOut || inCall) return;
    setLoggingOut(true);
    setActionError(null);
    try {
      await logOut();
      router.replace("/auth");
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setLoggingOut(false);
    }
  }
  async function handleMissedAlerts() {
    if (enablingAlerts) return;
    setEnablingAlerts(true);
    setActionError(null);
    try {
      const granted = await enableMissedAlerts();
      if (granted) Alert.alert(t("missedCallAlerts"), t("missedCallAlertsEnabled"));
    } catch { setActionError(t("setupRequestError")); }
    finally { setEnablingAlerts(false); }
  }
  async function changePresence(value: boolean) {
    if (!presence.ready || savingPresence) return;
    setSavingPresence(true);
    setActionError(null);
    try { await presence.setEnabled(value); }
    catch (error) { setActionError(errorMessage(error)); }
    finally { setSavingPresence(false); }
  }
  function openLink(url: string) {
    void Linking.openURL(url).catch(error => setActionError(errorMessage(error)));
  }
  return (
    <Page contentStyle={{ paddingHorizontal: 0, paddingTop: 0, gap: 0 }} headerStyle={{ paddingHorizontal: 16 }} header={
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable testID="settings-back" accessibilityRole="button" accessibilityLabel={t("back")}
          onPress={() => router.back()}
          style={({ pressed }) => ({ width: 48, height: 48, marginLeft: -12, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
          <ArrowLeft size={24} color={c.text} />
        </Pressable>
        <Label style={{ fontSize: 20, fontWeight: "600", flex: 1 }}>{t("settings")}</Label>
      </View>
    }>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 20, borderBottomWidth: 1, borderBottomColor: c.line }}>
        <UserRound size={24} color={c.muted} />
        <View style={{ flex: 1, gap: 4 }}>
          <Label muted style={{ fontSize: 14 }}>{t("account")}</Label>
          <Label style={{ fontSize: 20, lineHeight: 28 }}>{displayPhone(user?.phoneNumber ?? "")}</Label>
        </View>
      </View>
      {actionError && <View style={{ paddingHorizontal: 16, paddingTop: 12 }}><ErrorBanner message={actionError} /></View>}
      <SettingsRow title={t("callingSetup")} icon={Phone} testID="calling-settings"
        detail={t(canCall ? "callingReady" : "callingSetupNeeded")}
        onPress={() => router.push("/calling-setup")} />
      {missedAlertsSupported &&
        <SettingsRow title={t("missedCallAlerts")} icon={BellRing} testID="missed-call-alert-settings"
          busy={enablingAlerts} disabled={inCall || loggingOut}
          detail={t("missedCallAlertsDetail")} onPress={() => void handleMissedAlerts()} />}
      <SettingsRow title={t("language")} icon={Languages} detail={preference === "system" ? `${t("systemLanguage")} · ${languageName(language)}` : languageName(language)} testID="language-settings" onPress={() => router.push("/language")} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 18, borderBottomWidth: 1, borderBottomColor: c.line }}>
        <ClockIcon size={24} color={c.text} />
        <View style={{ flex: 1, gap: 2 }}>
          <Label style={{ fontSize: 18, fontWeight: "500" }}>{t("presenceSharing")}</Label>
          <Label muted style={{ fontSize: 14, lineHeight: 22 }}>{t("presenceSharingDetails")}</Label>
        </View>
        {presence.ready ? <Switch
          testID="presence-sharing"
          accessibilityLabel={t("presenceSharing")}
          value={presence.enabled}
          disabled={savingPresence}
          onValueChange={value => { void changePresence(value); }}
        /> : <Label muted>{t("presenceUnavailable")}</Label>}
      </View>
      <SettingsRow title={t("blocked")} icon={UserRoundX} onPress={() => router.push("/blocked")} />
      <SettingsRow title={t("support")} icon={Mail} onPress={() => openLink("mailto:info@silvergridtech.com")} />
      <SettingsRow title={t("privacy")} icon={Shield} onPress={() => openLink("https://famcall.web.app/privacy")} />
      <SettingsRow title={t("about")} icon={Info} onPress={() => Alert.alert(
        t("appName"), [t("aboutBody"), t("noEmergency"), t("version", { version })].join("\n\n"),
      )} />
      <SettingsRow title={t("logOut")} icon={LogOut} testID="log-out" busy={loggingOut} disabled={inCall}
        detail={inCall ? t("logOutAfterCall") : undefined} onPress={() => void handleLogOut()} />
      <SettingsRow title={t("deleteAccount")} icon={Trash2} danger disabled={loggingOut} onPress={() =>
        Alert.alert(t("deleteTitle"), t("deleteBody"), [
          { text: t("cancel"), style: "cancel" },
          { text: t("reviewDeletion"), style: "destructive", onPress: () => router.push("/delete-account") },
        ])
      } />
      <View style={{ paddingHorizontal: 16, paddingTop: 24 }}>
        <Label muted style={{ fontSize: 14 }}>{t("version", { version })}</Label>
      </View>
    </Page>
  );
}
