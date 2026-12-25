; Registers Relay as a web browser Windows can offer in Settings > Apps > Default apps. Windows lets
; only the person choose the default there; this puts Relay on the list. Run by Tauri's installer
; (tauri.conf.json, bundle.windows.nsis.installerHooks), so updates write it too.
;
; "RelayURL" and "Relay" are also in src/default_browser.rs. http and https must never be added to the
; deep-link plugin's schemes instead: its installer step writes to Software\Classes\http itself.

!define RELAY_CLIENT "Software\Clients\StartMenuInternet\Relay"
!define RELAY_PROGID "Software\Classes\RelayURL"

; SHCNE_ASSOCCHANGED, SHCNF_DWORD | SHCNF_FLUSH: tells Windows that what opens links has changed.
!macro RELAY_ASSOCIATIONS_CHANGED
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1003, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${RELAY_PROGID}" "" "Relay web address"
  WriteRegStr SHCTX "${RELAY_PROGID}" "URL Protocol" ""
  WriteRegStr SHCTX "${RELAY_PROGID}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${RELAY_PROGID}\Application" "ApplicationName" "Relay"
  WriteRegStr SHCTX "${RELAY_PROGID}\Application" "ApplicationIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${RELAY_PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""

  WriteRegStr SHCTX "${RELAY_CLIENT}" "" "Relay"
  WriteRegStr SHCTX "${RELAY_CLIENT}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${RELAY_CLIENT}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${RELAY_CLIENT}\Capabilities" "ApplicationName" "Relay"
  WriteRegStr SHCTX "${RELAY_CLIENT}\Capabilities" "ApplicationDescription" "Mail, chats, calendar, tasks and the web in one window."
  WriteRegStr SHCTX "${RELAY_CLIENT}\Capabilities" "ApplicationIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${RELAY_CLIENT}\Capabilities\StartMenu" "StartMenuInternet" "Relay"
  WriteRegStr SHCTX "${RELAY_CLIENT}\Capabilities\URLAssociations" "http" "RelayURL"
  WriteRegStr SHCTX "${RELAY_CLIENT}\Capabilities\URLAssociations" "https" "RelayURL"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Relay" "${RELAY_CLIENT}\Capabilities"
  !insertmacro RELAY_ASSOCIATIONS_CHANGED
!macroend

; After the files are gone, so an uninstall that stops early leaves Relay registered. An update that
; removes the old version first keeps it all: Relay may be the default browser.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "Software\RegisteredApplications" "Relay"
    DeleteRegKey SHCTX "${RELAY_CLIENT}"
    DeleteRegKey SHCTX "${RELAY_PROGID}"
    !insertmacro RELAY_ASSOCIATIONS_CHANGED
  ${EndIf}
!macroend
