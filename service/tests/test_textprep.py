from voice_service.textprep import (
    SpeechOptions,
    code_to_speech,
    extract_spoken_summary,
    markdown_to_speech,
    plain_to_speech,
    strip_spoken_summary,
)


def test_headings_are_spoken_without_hashes():
    spoken = markdown_to_speech("## Résultat des tests\n\nTout est vert.")
    assert "#" not in spoken
    assert "Titre : Résultat des tests." in spoken
    assert spoken.endswith("Tout est vert.")


def test_headings_can_skip_announcement():
    spoken = markdown_to_speech("# Titre", SpeechOptions(announce_headings=False))
    assert spoken == "Titre."


def test_bold_italic_and_inline_code_are_flattened():
    spoken = markdown_to_speech("Le **fichier** `main_index.py` est *prêt*.")
    assert "**" not in spoken and "`" not in spoken
    assert "main index.py" in spoken
    assert "fichier" in spoken and "prêt" in spoken


def test_short_bullets_use_ordinals():
    spoken = markdown_to_speech("- premier point\n- second point\n- troisième point")
    assert spoken.startswith("premièrement")
    assert "deuxièmement" in spoken
    assert "troisièmement" in spoken


def test_long_bullets_are_plain_sentences():
    long_item = " ".join(["mot"] * 20)
    spoken = markdown_to_speech(f"- {long_item}\n- {long_item}")
    assert "premièrement" not in spoken
    assert spoken.count("mot") >= 40


def test_code_block_is_announced_and_skipped_by_default():
    markdown = "Voici :\n\n```python\nx = 1\ny = 2\n```\n"
    spoken = markdown_to_speech(markdown)
    assert "Bloc de code python, 2 lignes." in spoken
    assert "égal" not in spoken


def test_code_block_can_be_read():
    markdown = "```python\nmy_value = 1\n```"
    spoken = markdown_to_speech(markdown, SpeechOptions(read_code=True, speak_symbols=True))
    assert "Bloc de code python, 1 ligne." in spoken
    assert "my value" in spoken


def test_links_are_announced_without_url():
    spoken = markdown_to_speech("Voir [la doc](https://example.com/x) pour plus d'infos.")
    assert "https" not in spoken
    assert "la doc, lien" in spoken


def test_bare_urls_become_link_word():
    spoken = markdown_to_speech("Disponible sur https://example.com/très/long/path maintenant.")
    assert "http" not in spoken
    assert "lien" in spoken


def test_table_is_spoken_with_columns():
    markdown = "| Nom | Valeur |\n|---|---|\n| a | 1 |\n| b | 2 |\n"
    spoken = markdown_to_speech(markdown)
    assert "Tableau, 2 colonnes." in spoken
    assert "Nom : a" in spoken
    assert "Valeur : 1" in spoken


def test_blockquote_is_announced():
    spoken = markdown_to_speech("> Une remarque importante")
    assert spoken.startswith("Citation :")


def test_emoji_are_removed():
    spoken = markdown_to_speech("C'est fait ✅ 🚀")
    assert "✅" not in spoken and "🚀" not in spoken
    assert "C'est fait" in spoken


def test_code_to_speech_splits_identifiers():
    assert "get user name" in code_to_speech("getUserName")
    assert "max value" in code_to_speech("max_value")


def test_spoken_summary_comment_is_not_read_aloud():
    markdown = "## Rapport\n\nVoici le détail complet du travail.\n\n<!-- say: Court. -->"
    spoken = markdown_to_speech(markdown)
    assert "say:" not in spoken
    assert "Court" not in spoken
    assert "Voici le détail complet du travail." in spoken


def test_plain_text_is_kept():
    spoken = plain_to_speech("Bonjour, ceci est un résumé simple")
    assert spoken == "Bonjour, ceci est un résumé simple."


def test_spoken_summary_roundtrip():
    markdown = "## Détail\n\nBeaucoup de texte.\n\n<say>J'ai corrigé le bug de rendu.</say>"
    assert extract_spoken_summary(markdown) == "J'ai corrigé le bug de rendu."
    stripped = strip_spoken_summary(markdown)
    assert "<say>" not in stripped
    assert "Beaucoup de texte." in stripped


def test_missing_summary_returns_none():
    assert extract_spoken_summary("Rien ici.") is None


def test_audio_normalization_boosts_quiet_input():
    import numpy as np

    from voice_service.engines import VoiceEngines

    engines = VoiceEngines.__new__(VoiceEngines)
    quiet = np.full(1000, 0.02, dtype=np.float32)
    normalized, peak = engines._normalize(quiet)
    assert abs(peak - 0.02) < 1e-6
    assert float(np.max(np.abs(normalized))) > 0.15


def test_audio_normalization_keeps_loud_input():
    import numpy as np

    from voice_service.engines import VoiceEngines

    engines = VoiceEngines.__new__(VoiceEngines)
    loud = np.full(1000, 0.8, dtype=np.float32)
    normalized, peak = engines._normalize(loud)
    assert abs(peak - 0.8) < 1e-6
    assert np.allclose(normalized, loud)
