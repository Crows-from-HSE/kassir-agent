"""Выход к ЮKassa мимо VPN: исходящие соединения привязываются к адресу физического интерфейса.

ЮKassa не отвечает на зарубежные IP, а системный VPN заворачивает весь трафик в туннель.
Если задать MCP_BIND_INTERFACE (например, en0), клиент MCP шлёт запросы с IP этого интерфейса,
и macOS отправляет их напрямую, минуя туннель. На сервере в России настройка не нужна.
"""

from __future__ import annotations

import ipaddress
import logging
import platform
import subprocess

import httpx

log = logging.getLogger(__name__)


class InterfaceError(RuntimeError):
    pass


def interface_ipv4(interface: str) -> str:
    """IPv4-адрес интерфейса: `ipconfig getifaddr` на macOS, `ip -4 addr` на Linux."""
    if platform.system() == "Darwin":
        command = ["ipconfig", "getifaddr", interface]
    else:
        command = ["ip", "-4", "-o", "addr", "show", "dev", interface]
    try:
        output = subprocess.run(command, capture_output=True, text=True, timeout=3, check=False).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise InterfaceError(f"Не удалось узнать адрес интерфейса {interface}: {exc}") from exc
    for token in output.replace("/", " ").split():
        try:
            address = ipaddress.IPv4Address(token)
        except ValueError:
            continue
        if not address.is_loopback:
            return str(address)
    raise InterfaceError(f"У интерфейса {interface} нет IPv4-адреса — он подключён к сети?")


def make_http_client(timeout: float, bind_interface: str | None = None) -> httpx.AsyncClient:
    if not bind_interface:
        return httpx.AsyncClient(timeout=timeout)
    address = interface_ipv4(bind_interface)
    log.info("MCP ЮKassa: исходящие соединения через %s (%s), мимо VPN", bind_interface, address)
    return httpx.AsyncClient(timeout=timeout, transport=httpx.AsyncHTTPTransport(local_address=address))
