; 卸载时的数据处理。
;
; 应用把配置、项目和 FRP 客户端放在 exe 同级的 config / projects / versions
; 目录里（便携模式）。Tauri 默认卸载器只删除自己安装的程序文件，内置的
; 「Delete the application data」复选框也只清理 %APPDATA% / %LOCALAPPDATA%，
; 不会碰这些目录 —— 这正是我们要的行为：覆盖安装 = 换掉 exe，数据原样保留。
;
; 历史教训：v0.2.0 ~ v0.5.1 这里会在卸载时弹窗询问「是否同时删除配置、
; 项目和 FRP 客户端」，默认按钮是「是」，而且 NSIS 的「升级」页面默认勾选
; 「先卸载旧版本再安装」，于是「覆盖安装」实际会先跑卸载器 → 用户顺手点
; 「是」→ 数据被永久删除。现在改为：
;
; - 默认永不删除便携数据；覆盖安装、静默卸载、交互卸载都保留。
; - 只有用户在卸载器里显式勾选「Delete the application data」时才清理，
;   并且清理前先把 store.json 复制一份到 %TEMP% 作为兜底。
; - 不递归删除整个 $INSTDIR，因为用户可能把程序放在包含其他文件的目录里。

!macro NSIS_HOOK_PREUNINSTALL
  ; 更新模式：保留数据。
  ${If} $UpdateMode = 1
    Goto ftpm_keep_data
  ${EndIf}

  ; 没有显式勾选「Delete the application data」：一律保留。
  ${If} $DeleteAppDataCheckboxState <> 1
    Goto ftpm_keep_data
  ${EndIf}

  ; 用户显式要求删除：先把 store.json 拷一份到 %TEMP%，再清理。
  ${If} ${FileExists} "$INSTDIR\config\store.json"
    CreateDirectory "$TEMP\frptm-uninstall-backup"
    CopyFiles /SILENT "$INSTDIR\config\store.json" "$TEMP\frptm-uninstall-backup\store.json"
  ${EndIf}
  RMDir /r "$INSTDIR\config"
  RMDir /r "$INSTDIR\projects"
  RMDir /r "$INSTDIR\versions"

  ftpm_keep_data:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; 数据目录保留后安装目录通常非空；非递归删除，避免误删用户文件。
  RMDir "$INSTDIR"
!macroend
