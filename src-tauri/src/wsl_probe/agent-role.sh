# Shared by WSL attribution and liveness. Keep argv contents inside the guest.
# A zombie has an empty cmdline/environ but can inherit a pane marker through
# its live parent. Only a proven kernel exit state excludes it; stopped and
# unreadable processes remain candidates.
laymux_is_terminated_process() {
  [ -r "$1/status" ] || return 1
  while read -r laymux_state_key laymux_state_code laymux_state_detail; do
    [ "$laymux_state_key" = 'State:' ] || continue
    case "$laymux_state_code" in
      Z|X) return 0 ;;
      *) return 1 ;;
    esac
  done < "$1/status" 2>/dev/null
  return 1
}

# Only the observed, explicit entry mode proves this is a Chrome host rather
# than a conversation. An unreadable command line preserves the candidate.
laymux_is_claude_chrome_host() {
  case "$2" in
    [cC][lL][aA][uU][dD][eE]|[cC][lL][aA][uU][dD][eE].[eE][xX][eE]) ;;
    *) return 1 ;;
  esac
  [ -r "$1/cmdline" ] || return 1
  # Translate embedded newlines away before translating NUL delimiters, so a
  # newline inside one argument cannot masquerade as an argv boundary.
  laymux_claude_mode=$(LC_ALL=C tr '\000\n' '\n\001' < "$1/cmdline" 2>/dev/null | sed -n '2p')
  [ "$laymux_claude_mode" = '--chrome-native-host' ]
}

# Claude's supervisor can retain the pane marker after detaching from its TUI.
# Only the observed daemon entry mode proves this is a service, not a dialogue.
laymux_is_claude_daemon() {
  case "$2" in
    [cC][lL][aA][uU][dD][eE]|[cC][lL][aA][uU][dD][eE].[eE][xX][eE]) ;;
    *) return 1 ;;
  esac
  [ -r "$1/cmdline" ] || return 1
  laymux_claude_daemon_mode=$(LC_ALL=C tr '\000\n' '\n\001' < "$1/cmdline" 2>/dev/null | sed -n '2p')
  [ "$laymux_claude_daemon_mode" = 'daemon' ]
}

# A daemon can retain LX_TERMINAL_ID after its TUI returns to the shell.
# Only an exact argv[1] proves the observed server role; unknown modes remain
# candidates, including when cmdline is unreadable.
laymux_is_codex_app_server() {
  case "$2" in
    [cC][oO][dD][eE][xX]|[cC][oO][dD][eE][xX].[eE][xX][eE]) ;;
    *) return 1 ;;
  esac
  [ -r "$1/cmdline" ] || return 1
  laymux_codex_mode=$(LC_ALL=C tr '\000\n' '\n\001' < "$1/cmdline" 2>/dev/null | sed -n '2p')
  [ "$laymux_codex_mode" = 'app-server' ]
}

laymux_is_agent_helper() {
  laymux_is_claude_chrome_host "$1" "$2" || laymux_is_claude_daemon "$1" "$2" || laymux_is_codex_app_server "$1" "$2"
}

# Read both identifiers from one environment. An embedded newline in a value
# must not manufacture a second record. Never pass the token to an external
# command as an argument, or return it to the host.
laymux_read_environment() {
  unset terminal_id hook_token home codex_home grok_home
  env_lines=$(LC_ALL=C tr '\000\n' '\n\001' < "$1/environ" 2>/dev/null) || return 1
  while IFS= read -r entry; do
    case "$entry" in
      LX_TERMINAL_ID=*) [ "${terminal_id+x}" = x ] || terminal_id=${entry#*=} ;;
      LX_AGENT_HOOK_TOKEN=*) [ "${hook_token+x}" = x ] || hook_token=${entry#*=} ;;
      HOME=*) [ "${home+x}" = x ] || home=${entry#*=} ;;
      CODEX_HOME=*) [ "${codex_home+x}" = x ] || codex_home=${entry#*=} ;;
      GROK_HOME=*) [ "${grok_home+x}" = x ] || grok_home=${entry#*=} ;;
    esac
  done <<EOF
$env_lines
EOF
  unset env_lines
  return 0
}

# Only candidates need a digest. A missing or invalid UUID or failed digest
# leaves this candidate unverified, never a proven foreign PTY.
laymux_owner_digest() {
  owner=
  case "$hook_token" in
    # The shape below fixes four separators. Reject any extra hyphen
    # (including one in a ? position) and any non-lowercase-hex digit.
    *-*-*-*-*-*|*[!0123456789abcdef-]*) return 0 ;;
    ????????-????-4???-[89ab]???-????????????) ;;
    *) return 0 ;;
  esac
  if digest=$(printf '%s' "$hook_token" | sha256sum 2>/dev/null); then
    owner=${digest%% *}
  fi
}
