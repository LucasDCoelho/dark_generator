"""Configuração estática (variáveis de ambiente), padrões por canal e modelos de nicho."""

from __future__ import annotations

import copy
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

from pydantic_settings import BaseSettings, SettingsConfigDict


class EnvSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    claude_model: str = "claude-opus-5-5"
    pexels_api_key: str = ""
    data_dir: Path = Path("./data")
    host: str = "127.0.0.1"
    port: int = 8000
    dashboard_token: str = ""
    tts_provider: str = "edge"  # padrão quando não há ElevenLabs: edge | silent (silent = testes)
    elevenlabs_api_key: str = ""
    public_base_url: str = ""  # ex.: https://meu-servidor.com (callback OAuth e links do MCP)
    # Uploads por dia por projeto do Google Cloud (a cota é por projeto, não por canal).
    youtube_uploads_per_project_per_day: int = 6
    # Chave simples da YouTube Data API para o scanner de tendências (de preferência de outro projeto,
    # para não gastar a cota de uploads). Sem ela, usa o OAuth de um canal conectado.
    youtube_api_key: str = ""
    # Clipes (música + capa → lyric video) pelo MCP: transcrição no servidor com faster-whisper.
    whisper_model: str = "small"  # tiny | base | small | medium | large-v3, ou caminho de um modelo CTranslate2
    whisper_device: str = "cpu"
    whisper_compute_type: str = "int8"
    clips_font: str = "Inter"  # fonte da letra/título (peso 900); sem ela, o libass usa a mais parecida
    clips_x264_preset: str = "medium"
    clips_max_input_mb: int = 80
    clips_max_minutes: int = 12
    clips_allow_private_urls: bool = False  # baixar entradas de IPs internos (desligado: evita SSRF)

    @property
    def db_path(self) -> Path:
        return self.data_dir / "darkgen.sqlite3"

    @property
    def videos_dir(self) -> Path:
        return self.data_dir / "videos"

    @property
    def music_dir(self) -> Path:
        return self.data_dir / "music"

    @property
    def channels_dir(self) -> Path:
        return self.data_dir / "channels"

    @property
    def youtube_client_secret(self) -> Path:
        """Credencial OAuth global (cada canal pode ter a sua, para dividir a cota)."""
        return self.data_dir / "client_secret.json"

    def channel_dir(self, channel_id: int) -> Path:
        d = self.channels_dir / str(channel_id)
        d.mkdir(parents=True, exist_ok=True)
        return d

    def base_url(self) -> str:
        return self.public_base_url.rstrip("/") or f"http://{'localhost' if self.host in ('127.0.0.1', '0.0.0.0') else self.host}:{self.port}"

    def ensure_dirs(self) -> None:
        for d in (self.data_dir, self.videos_dir, self.music_dir, self.channels_dir):
            d.mkdir(parents=True, exist_ok=True)


@lru_cache
def env() -> EnvSettings:
    s = EnvSettings()
    s.ensure_dirs()
    return s


def tz_of(channel: dict) -> ZoneInfo:
    return ZoneInfo(channel["settings"]["timezone"])


# Configurações de cada canal (editáveis no painel / via MCP).
DEFAULT_CHANNEL_SETTINGS: dict = {
    "autopilot": True,  # gera e agenda sozinho todos os dias
    "approval_required": False,  # se True, vídeos esperam aprovação antes do upload
    "shorts_per_day": 2,
    "long_per_day": 1,
    "plan_days_ahead": 1,  # quantos dias à frente manter preenchidos
    "min_gap_hours": 3,  # intervalo mínimo entre publicações do mesmo canal
    "niche": (
        "canal dark brasileiro: casos reais perturbadores, mistérios não resolvidos, lendas urbanas, "
        "fenômenos inexplicáveis e curiosidades sombrias da história"
    ),
    "style": "narrador sério e atmosférico, frases curtas, suspense crescente",
    "content_mix": ["caso_real", "misterio", "lenda_urbana", "curiosidade_sombria", "historia_sombria"],
    "language": "pt-BR",
    "timezone": "America/Sao_Paulo",  # fuso do PÚBLICO-ALVO (define os melhores horários)
    "voice": "pt-BR-AntonioNeural",
    "voice_rate": "-6%",
    "voice_pitch": "-4Hz",
    "category_id": "24",  # Entretenimento
    "default_tags": ["dark", "mistério", "terror", "casos reais", "curiosidades"],
    "synthetic_media_disclosure": False,
    "research_with_web": True,  # pesquisa na web antes de escrever casos reais
    "music_volume": 0.14,
    "long_target_minutes": 8,
    "subtitle_color": "#FF4B4B",  # cor de destaque das legendas dos Shorts (identidade visual)
    # Séries em partes (episódios em dias seguidos, com gancho entre eles)
    "auto_series": False,  # piloto automático também cria séries
    "series_parts": 3,
    "series_every_days": 7,  # intervalo entre o início de séries automáticas
    "series_kind": "short",  # short | long
    "series_playlists": True,  # cria uma playlist por série no YouTube (requer reconectar o canal)
    "series_format": "narrated",  # narrated (narrador) | novela (personagens, diálogos, várias vozes)
    "min_duration_s": 0,  # duração mínima do vídeo (61 = elegível ao Creator Rewards do TikTok)
    # Publicação: manual = fila "Pronto para postar" com o kit de cada rede; youtube_api = upload automático
    "publish_mode": "manual",
    "platforms": ["tiktok", "kwai", "instagram", "youtube"],
    # Voz: auto = ElevenLabs se houver ELEVENLABS_API_KEY, senão edge-tts
    "tts_provider": "auto",
    "eleven_model": "eleven_multilingual_v2",
    "eleven_narrator_voice": "JBFqnCBsd6RMkjVDRZzb",
    "eleven_male_voices": ["pNInz6obpgDQGcFmaJgB", "onwK4e9ZLuTAKqWW03F9"],
    "eleven_female_voices": ["21m00Tcm4TlvDq8ikWAM", "EXAVITQu4vr4xnSDxMaL"],
    "eleven_stability": 0.45,
    "eleven_similarity": 0.8,
    "eleven_style": 0.25,
    "eleven_speed": 1.0,
    "edge_female_voice": "pt-BR-FranciscaNeural",
}


def merge_settings(stored: dict | None) -> dict:
    base = copy.deepcopy(DEFAULT_CHANNEL_SETTINGS)
    base.update({k: v for k, v in (stored or {}).items() if k in DEFAULT_CHANNEL_SETTINGS})
    return base


def coerce_settings(changes: dict) -> dict:
    """Valida e converte tipos de um dicionário parcial de configurações."""
    unknown = set(changes) - set(DEFAULT_CHANNEL_SETTINGS)
    if unknown:
        raise ValueError(f"Configurações desconhecidas: {', '.join(sorted(unknown))}")
    out = {}
    for k, v in changes.items():
        default = DEFAULT_CHANNEL_SETTINGS[k]
        if isinstance(default, bool):
            v = v if isinstance(v, bool) else str(v).lower() in ("1", "true", "sim", "yes", "on")
        elif isinstance(default, int):
            v = int(v)
        elif isinstance(default, float):
            v = float(v)
        elif isinstance(default, list):
            v = [s.strip() for s in v.split(",")] if isinstance(v, str) else list(v)
            v = [s for s in v if s]
        elif isinstance(default, str):
            v = str(v)
        out[k] = v
    if "timezone" in out:
        try:
            ZoneInfo(out["timezone"])
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"Fuso horário inválido: {out['timezone']}") from e
    return out


# Linguagem do texto gerado pelo sistema (descrição, avisos), por idioma do canal.
LANG_TEXT = {
    "pt": {"fiction": "⚠️ História de ficção / lenda.", "sources": "Fontes", "wpm": 140, "name": "português do Brasil",
           "part": "Parte", "previous": "Parte anterior", "series": "Série", "playlist": "Assista a série completa",
           "narrator": "NARRADOR", "continues": "CONTINUA NA PARTE", "end": "FIM",
           "follow": "Siga para não perder a próxima parte!"},
    "en": {"fiction": "⚠️ Fictional story / legend.", "sources": "Sources", "wpm": 150, "name": "English (US)",
           "part": "Part", "previous": "Previous part", "series": "Series", "playlist": "Watch the full series",
           "narrator": "NARRATOR", "continues": "CONTINUES IN PART", "end": "THE END",
           "follow": "Follow so you don't miss the next part!"},
    "es": {"fiction": "⚠️ Historia de ficción / leyenda.", "sources": "Fuentes", "wpm": 150, "name": "español latinoamericano",
           "part": "Parte", "previous": "Parte anterior", "series": "Serie", "playlist": "Mira la serie completa",
           "narrator": "NARRADOR", "continues": "CONTINÚA EN LA PARTE", "end": "FIN",
           "follow": "¡Sígueme para no perderte la próxima parte!"},
}


def lang_text(language: str) -> dict:
    code = language.split("-")[0].lower()
    return LANG_TEXT.get(code) or {**LANG_TEXT["en"], "name": language}


# Modelos de nicho: ponto de partida para criar canais rapidamente.
NICHE_PRESETS: dict[str, dict] = {
    "casos_reais_br": {
        "label": "Casos reais (BR)",
        "description": "Crimes e investigações reais. Demanda alta, mas nicho saturado e mais sensível para "
                       "anunciantes: diferencie com casos brasileiros pouco conhecidos.",
        "settings": {
            "niche": "casos criminais reais e investigações famosas e pouco conhecidas, do Brasil e do mundo, "
                     "contados com respeito às vítimas e foco no mistério e na investigação",
            "content_mix": ["caso_real", "investigacao", "caso_nao_resolvido"],
            "default_tags": ["casos reais", "true crime", "investigação", "mistério", "crimes reais"],
        },
    },
    "misterios_historia": {
        "label": "Mistérios da história",
        "description": "Desaparecimentos, civilizações perdidas, enigmas arqueológicos e eventos inexplicados.",
        "settings": {
            "niche": "mistérios históricos não resolvidos: desaparecimentos, enigmas arqueológicos, "
                     "civilizações perdidas, documentos e artefatos inexplicados",
            "content_mix": ["misterio", "historia_sombria", "desaparecimento", "arqueologia"],
            "default_tags": ["mistérios", "história", "enigmas", "desaparecimentos", "inexplicável"],
        },
    },
    "lendas_br": {
        "label": "Lendas e folclore sombrio (BR)",
        "description": "Lendas urbanas e folclore brasileiro, com origem e relatos (ficção marcada).",
        "settings": {
            "niche": "lendas urbanas e folclore sombrio brasileiro: origem histórica, relatos e variações regionais",
            "content_mix": ["lenda_urbana", "folclore", "relato"],
            "default_tags": ["lendas urbanas", "folclore", "terror brasileiro", "lendas", "assombração"],
            "research_with_web": False,
        },
    },
    "contos_terror": {
        "label": "Contos de terror em série (ficção)",
        "description": "Terror original narrado em capítulos com cliffhanger — o formato que mais prende no "
                       "TikTok/Kwai/Shorts. 100% ficção, baixo risco para anúncios.",
        "settings": {
            "niche": "contos de terror originais narrados (creepypasta), sempre apresentados como ficção, "
                     "de preferência em capítulos curtos com gancho no fim para o próximo episódio",
            "content_mix": ["creepypasta", "conto_de_terror"],
            "default_tags": ["creepypasta", "terror", "contos de terror", "histórias de terror", "medo"],
            "research_with_web": False,
            "style": "narrador em primeira pessoa, tom íntimo e tenso, descrições sensoriais",
            "auto_series": True,
            "series_parts": 4,
            "series_every_days": 5,
        },
    },
    "curiosidades_sombrias": {
        "label": "Curiosidades sombrias",
        "description": "Fatos perturbadores e pouco conhecidos sobre ciência, história e o corpo humano.",
        "settings": {
            "niche": "curiosidades sombrias e fatos perturbadores pouco conhecidos sobre história, ciência, "
                     "medicina antiga, natureza e comportamento humano",
            "content_mix": ["curiosidade_sombria", "historia_sombria", "ciencia_sombria"],
            "default_tags": ["curiosidades", "fatos sombrios", "você sabia", "história", "bizarro"],
            "shorts_per_day": 3,
            "long_per_day": 0,
        },
    },
    "paranormal": {
        "label": "Paranormal e inexplicável",
        "description": "Casos paranormais famosos, lugares assombrados e fenômenos sem explicação.",
        "settings": {
            "niche": "casos paranormais documentados, lugares assombrados e fenômenos inexplicáveis, "
                     "apresentando relatos e explicações céticas",
            "content_mix": ["paranormal", "lugar_assombrado", "fenomeno_inexplicavel"],
            "default_tags": ["paranormal", "assombrado", "sobrenatural", "inexplicável", "mistério"],
        },
    },
    "oceano_profundo": {
        "label": "Oceano profundo e espaço",
        "description": "O lado assustador do oceano profundo e do universo (fatos científicos).",
        "settings": {
            "niche": "o lado assustador e desconhecido do oceano profundo e do universo, com fatos científicos reais",
            "content_mix": ["oceano_profundo", "espaco", "criatura_real"],
            "default_tags": ["oceano", "espaço", "universo", "medo do desconhecido", "ciência"],
        },
    },
    "historia_nao_contada": {
        "label": "História que não te contaram",
        "description": "Mistérios e fatos sombrios da história com o ângulo 'isso não te ensinaram na escola' — "
                       "apontado como subestimado no Instagram e forte em longos.",
        "settings": {
            "niche": "fatos sombrios e mistérios da história que não aparecem nos livros escolares: eventos "
                     "esquecidos, decisões perturbadoras, segredos revelados por documentos e arqueologia",
            "content_mix": ["historia_sombria", "misterio", "fato_esquecido", "arqueologia"],
            "default_tags": ["história", "não te contaram", "mistérios", "fatos históricos", "história sombria"],
        },
    },
    "sobreviventes": {
        "label": "Sobreviventes e desastres reais",
        "description": "Histórias reais de sobrevivência (mar, montanha, aviação, desastres) com começo, meio "
                       "e fim — pouca saturação, alta retenção. Tratar tragédias com respeito.",
        "settings": {
            "niche": "histórias reais de sobrevivência extrema e desastres: naufrágios, acidentes aéreos, "
                     "pessoas perdidas em montanhas, selvas e no mar, contadas com respeito às vítimas e foco "
                     "nas decisões que salvaram vidas",
            "content_mix": ["sobrevivencia", "naufragio", "desastre_aereo", "perdido_na_natureza"],
            "default_tags": ["sobrevivência", "história real", "desastres", "naufrágio", "sobreviventes"],
            "style": "narrador documental tenso, minuto a minuto, foco nas decisões e no que deu errado",
            "auto_series": True,
            "series_parts": 3,
        },
    },
    "psicologia_sombria": {
        "label": "Psicologia do comportamento humano",
        "description": "Por que as pessoas fazem coisas perturbadoras: experimentos famosos, vieses, "
                       "manipulação (educativo). Alta taxa de salvamento no Instagram.",
        "settings": {
            "niche": "psicologia e comportamento humano em seu lado sombrio, de forma educativa: experimentos "
                     "famosos, vieses cognitivos, efeito de grupo, manipulação e como se proteger dela",
            "content_mix": ["experimento", "vies_cognitivo", "comportamento", "manipulacao_explicada"],
            "default_tags": ["psicologia", "comportamento humano", "mente", "experimentos", "curiosidades"],
            "research_with_web": True,
            "style": "narrador curioso e direto, explica com exemplos do dia a dia, termina com uma reflexão",
        },
    },
    "liminal_en": {
        "label": "Liminal spaces / Backrooms (EN)",
        "description": "Ficção liminar, Backrooms e analog horror em inglês — interesse em alta após o filme "
                       "da A24 (mai/2026). Lore original, nunca copiar séries existentes.",
        "settings": {
            "language": "en-US",
            "timezone": "America/New_York",
            "voice": "en-US-GuyNeural",
            "voice_rate": "-8%",
            "voice_pitch": "-3Hz",
            "niche": "original liminal-space fiction: empty places that feel wrong, original Backrooms-style "
                     "levels and entities, analog-horror style logs and found documents — always original lore",
            "style": "calm, unsettling narrator reading logs and reports, long pauses, understated dread",
            "content_mix": ["liminal_space", "original_level", "found_log", "entity_report"],
            "default_tags": ["liminal spaces", "backrooms", "analog horror", "creepy", "horror story"],
            "research_with_web": False,
            "subtitle_color": "#E8D44D",
            "auto_series": True,
            "series_parts": 4,
            "series_every_days": 5,
        },
    },
    "mininovela_suspense": {
        "label": "Mininovela de suspense (TikTok/Kwai)",
        "description": "Novela vertical em capítulos de 61-110s com personagens e vozes próprias: segredos, "
                       "desaparecimentos, sobrenatural. Formato que mais cresce no Kwai; elegível ao TikTok (>60s).",
        "settings": {
            "niche": "mininovelas originais de suspense e mistério: segredos de família, desaparecimentos, "
                     "casas e cidades com algo errado, toques de sobrenatural — sempre ficção",
            "style": "novela vertical: diálogos curtos e tensos entre personagens, narrador só para ligar as cenas",
            "content_mix": ["mininovela_suspense", "misterio_familiar", "sobrenatural"],
            "default_tags": ["mininovela", "novela", "suspense", "mistério", "série"],
            "research_with_web": False,
            "shorts_per_day": 0,
            "long_per_day": 0,
            "auto_series": True,
            "series_format": "novela",
            "series_parts": 5,
            "series_every_days": 4,
            "series_playlists": False,
            "min_duration_s": 61,
            "subtitle_color": "#FFD23F",
        },
    },
    "mininovela_drama": {
        "label": "Mininovela de drama e reviravoltas",
        "description": "Traições, heranças, segredos e vinganças em capítulos curtos — o gênero mais popular "
                       "das mininovelas no Brasil. Ficção com personagens fixos e várias vozes.",
        "settings": {
            "niche": "mininovelas originais de drama: traições, segredos de família, heranças, vinganças e "
                     "reviravoltas, com personagens marcantes — sempre ficção, sem conteúdo explícito",
            "style": "novela de TV em ritmo de rede social: conflito logo no início, falas afiadas, reviravolta no fim",
            "content_mix": ["drama_familiar", "traicao", "vinganca", "segredo"],
            "default_tags": ["mininovela", "novela", "drama", "reviravolta", "série"],
            "research_with_web": False,
            "shorts_per_day": 0,
            "long_per_day": 0,
            "auto_series": True,
            "series_format": "novela",
            "series_parts": 6,
            "series_every_days": 5,
            "series_playlists": False,
            "min_duration_s": 61,
            "subtitle_color": "#FF5FA2",
        },
    },
    "unsolved_en": {
        "label": "Unsolved Mysteries (EN-US)",
        "description": "Canal em inglês (RPM maior): mistérios e casos reais para público dos EUA.",
        "settings": {
            "language": "en-US",
            "timezone": "America/New_York",
            "voice": "en-US-ChristopherNeural",
            "voice_rate": "-4%",
            "voice_pitch": "-2Hz",
            "niche": "unsolved mysteries, strange disappearances and real unexplained cases from around the world",
            "style": "calm, deep documentary narrator, short sentences, rising suspense",
            "content_mix": ["unsolved_case", "disappearance", "mystery", "dark_history"],
            "default_tags": ["unsolved mysteries", "true crime", "mystery", "creepy", "dark history"],
        },
    },
    "misterios_es": {
        "label": "Misterios (ES-LatAm)",
        "description": "Canal em espanhol para América Latina: mistérios e casos reais.",
        "settings": {
            "language": "es-MX",
            "timezone": "America/Mexico_City",
            "voice": "es-MX-JorgeNeural",
            "voice_rate": "-5%",
            "voice_pitch": "-3Hz",
            "niche": "misterios sin resolver, casos reales y leyendas oscuras de América Latina y del mundo",
            "style": "narrador serio y atmosférico, frases cortas, suspenso creciente",
            "content_mix": ["caso_real", "misterio", "leyenda", "historia_oscura"],
            "default_tags": ["misterios", "casos reales", "leyendas", "terror", "historias oscuras"],
        },
    },
}
