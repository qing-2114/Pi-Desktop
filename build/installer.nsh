!macro customInstall
  ; Initialize user-isolated Pi Desktop data directory at %USERPROFILE%\.pi_desktop
  ; Empty subdirectories do not block one-time legacy migration from %APPDATA%\pi-desktop on first launch.
  CreateDirectory "$PROFILE\.pi_desktop"
  CreateDirectory "$PROFILE\.pi_desktop\models"
  CreateDirectory "$PROFILE\.pi_desktop\plugins"
  CreateDirectory "$PROFILE\.pi_desktop\sessions"
  CreateDirectory "$PROFILE\.pi_desktop\skills"
  CreateDirectory "$PROFILE\.pi_desktop\skills\code-agent"
  CreateDirectory "$PROFILE\.pi_desktop\skills\bots"
  CreateDirectory "$PROFILE\.pi_desktop\skills\general"
!macroend
