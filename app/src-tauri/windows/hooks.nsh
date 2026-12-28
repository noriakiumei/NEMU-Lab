; NEMU. のインストーラーに足す処理（tauri.conf.json の bundle.windows.nsis.installerHooks から読む）。#176
;
; ショートカットとタスクバーのアイコンは、NEMU. が起動したときに、選んでいるアイコンの .ico
; （中身から決めた名前なので、絵が変わればファイル名も変わる）に向け直す（src/shortcut_icon.rs）。
; ここでは、入れ直した exe が変わったことを、その exe についてだけエクスプローラーに知らせる。
; PC 全体のアイコンのキャッシュは読み直さない。
; いまのアイコンは仮のもので、あとでデザインを直す予定（#135）。

!macro NSIS_HOOK_POSTINSTALL
  ; SHCNE_UPDATEITEM（0x2000）を SHCNF_PATHW（0x0005）で、NEMU. の exe についてだけ送る
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x0005, w "$INSTDIR\${MAINBINARYNAME}.exe", p 0)'
  DetailPrint "NEMU. のアイコンが変わったことを Windows に知らせました"
!macroend

; Copilot キーの置き換え（src/hear/copilot_key.rs）：アンインストールするとき、NEMU. が書きかえる前の Windows の設定に戻す。
; 変える前の値は HKCU\Software\NEMU\CopilotKey にある（Had… が "1" なら値があった、"0" ならなかった）。
; 入れ直しでもここを通るが、置き換えがオンなら、NEMU. が次に起動したときにもう一度書きかえる
!macro NEMU_RESTORE_COPILOT_VALUE NAME
  ReadRegStr $1 HKCU "Software\NEMU\CopilotKey" "Had${NAME}"
  StrCmp $1 "1" 0 +4
    ReadRegStr $2 HKCU "Software\NEMU\CopilotKey" "${NAME}"
    WriteRegStr HKCU "Software\Microsoft\Windows\Shell\BrandedKey" "${NAME}" $2
    Goto +2
  DeleteRegValue HKCU "Software\Microsoft\Windows\Shell\BrandedKey" "${NAME}"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $0 HKCU "Software\NEMU\CopilotKey" "Active"
  StrCmp $0 "1" 0 nemu_copilot_done
    !insertmacro NEMU_RESTORE_COPILOT_VALUE "BrandedKeyChoiceType"
    !insertmacro NEMU_RESTORE_COPILOT_VALUE "AppAumid"
    DeleteRegKey HKCU "Software\NEMU\CopilotKey"
    DetailPrint "Copilot キーの Windows の設定を、NEMU. を入れる前に戻しました"
  nemu_copilot_done:
  ; インストールの途中で選んだ同意（まだ NEMU. が読んでいなければ残っている）も消す
  DeleteRegKey HKCU "Software\NEMU\Setup"
!macroend

; ---- AI との接続の同意（src/consent.rs）：インストールの途中（入れ終わったあと、完了の画面の前）で確かめる ----
; 結果は HKCU\Software\NEMU\Setup（Version・AI・Copilot）に書き、NEMU. が次に起動したときに読んで消す。
; 版（Version）は src/consent.rs の VERSION と同じにする。更新（/UPDATE）・おまかせ（/P）・サイレント（/S）では出さず、
; そのときは NEMU. の中の画面で聞く
!include nsDialogs.nsh
!define NEMU_CONSENT_VERSION "1"

Var NemuCopilotBox
Var NemuAllBox
Var NemuReadBox
Var NemuCostBox
Var NemuLaterBox

!macro NSIS_HOOK_PREFINISHPAGE
  Page custom NemuAboutAiPage
  Page custom NemuConsentPage NemuConsentLeave

  Function NemuSkipConsent
    ${If} $PassiveMode = 1
    ${OrIf} $UpdateMode = 1
    ${OrIf} ${Silent}
      Abort
    ${EndIf}
  FunctionEnd

  Function NemuAboutAiPage
    Call NemuSkipConsent
    !insertmacro MUI_HEADER_TEXT "AI との接続について" "接続先と、送るデータを読んでください"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0 0 100% 100% "NEMU. は、返事を考えるときや、PC の操作を任せるときに、外の AI につなぎます。$\r$\n$\r$\n■ 接続先：Claude Code（Anthropic）・Codex（OpenAI）・Antigravity（Google）のうち、この PC に入れて選んだ 1 つ。あなたのアカウントのログインで使います。$\r$\n$\r$\n■ 送るデータ：文字（話しかけたこと・NEMU. の記憶）、添付した写真、任せた作業の画面の画像。話しかけた声はこの PC の中で文字にし、音声そのものは、設定でオンにしないかぎり送りません。$\r$\n$\r$\n■ トークンと料金：AI に接続すると、話しかけるたび、また NEMU. が自分から話しかけるとき（ルーティン）にも、接続先のトークン（利用量）を消費します。契約しているプランによっては、利用料金が発生する場合があります。使った量と料金は、それぞれのサービスの画面で確かめてください。$\r$\n$\r$\n同意は、あとから NEMU. の設定の「頭脳」でいつでも取り消せます。"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function NemuConsentPage
    Call NemuSkipConsent
    !insertmacro MUI_HEADER_TEXT "確認すること" "読んだ内容を確かめて、AI に接続するかを選んでください"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 0 100% 18u "Copilot キーを NEMU. の入力に置き換える（Windows の Copilot キーの設定を書きかえます。設定の「声」でオフにするか、アンインストールすると元に戻ります）"
    Pop $NemuCopilotBox
    ${NSD_AddStyle} $NemuCopilotBox ${BS_MULTILINE}
    ${NSD_OnClick} $NemuCopilotBox NemuConsentUpdate
    ${NSD_CreateLabel} 0 22u 100% 10u "確認すること（AI に接続するときに要ります）"
    Pop $0
    ${NSD_CreateCheckbox} 0 34u 100% 14u "すべてに同意する"
    Pop $NemuAllBox
    ${NSD_CreateCheckbox} 12u 50u -12u 14u "接続先と、送るデータの種類を読んだ"
    Pop $NemuReadBox
    ${NSD_CreateCheckbox} 12u 66u -12u 14u "接続するとトークンを消費し、料金がかかる場合があることを理解した"
    Pop $NemuCostBox
    ${NSD_CreateCheckbox} 0 90u 100% 14u "今は AI に接続しない（あとで NEMU. の設定から同意できます）"
    Pop $NemuLaterBox
    ${NSD_OnClick} $NemuAllBox NemuConsentAll
    ${NSD_OnClick} $NemuReadBox NemuConsentUpdate
    ${NSD_OnClick} $NemuCostBox NemuConsentUpdate
    ${NSD_OnClick} $NemuLaterBox NemuConsentUpdate
    Call NemuConsentUpdate
    nsDialogs::Show
  FunctionEnd

  ; 「すべてに同意する」：確認の 2 つをまとめてチェックする・外す
  Function NemuConsentAll
    ${NSD_GetState} $NemuAllBox $1
    ${NSD_SetState} $NemuReadBox $1
    ${NSD_SetState} $NemuCostBox $1
    Call NemuConsentUpdate
  FunctionEnd

  ; 「同意して接続」は、送るデータと料金の 2 つの確認にチェックするまで押せない（#664）。
  ; Copilot キーの置き換えは、上の欄を選んだこと自体が答えなので、別の確認は聞かない。
  ; 「今は AI に接続しない」なら、チェックなしで次へ進める
  Function NemuConsentUpdate
    StrCpy $2 1
    ${NSD_GetState} $NemuReadBox $3
    ${If} $3 != ${BST_CHECKED}
      StrCpy $2 0
    ${EndIf}
    ${NSD_GetState} $NemuCostBox $3
    ${If} $3 != ${BST_CHECKED}
      StrCpy $2 0
    ${EndIf}
    ; 2 つとも付いていれば「すべてに同意する」も付ける（1 つ外したら外す）
    ${If} $2 == 1
      ${NSD_Check} $NemuAllBox
    ${Else}
      ${NSD_Uncheck} $NemuAllBox
    ${EndIf}
    GetDlgItem $4 $HWNDPARENT 1
    ${NSD_GetState} $NemuLaterBox $3
    ${If} $3 == ${BST_CHECKED}
      SendMessage $4 ${WM_SETTEXT} 0 "STR:次へ >"
      EnableWindow $4 1
    ${Else}
      SendMessage $4 ${WM_SETTEXT} 0 "STR:同意して接続"
      EnableWindow $4 $2
    ${EndIf}
  FunctionEnd

  Function NemuConsentLeave
    ${NSD_GetState} $NemuLaterBox $3
    ${If} $3 == ${BST_CHECKED}
      StrCpy $5 "0"
    ${Else}
      StrCpy $5 "1"
    ${EndIf}
    ; Copilot キーは、置き換える欄を選んだときだけ置き換える
    ${NSD_GetState} $NemuCopilotBox $3
    ${If} $3 == ${BST_CHECKED}
      StrCpy $6 "1"
    ${Else}
      StrCpy $6 "0"
    ${EndIf}
    WriteRegStr HKCU "Software\NEMU\Setup" "Version" "${NEMU_CONSENT_VERSION}"
    WriteRegStr HKCU "Software\NEMU\Setup" "AI" $5
    WriteRegStr HKCU "Software\NEMU\Setup" "Copilot" $6
    GetDlgItem $4 $HWNDPARENT 1
    SendMessage $4 ${WM_SETTEXT} 0 "STR:次へ >"
  FunctionEnd
!macroend
