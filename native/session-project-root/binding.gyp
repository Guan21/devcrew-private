{
  "targets": [{
    "target_name": "session-project-root",
    "sources": [],
    "defines": ["NAPI_VERSION=8"],
    "conditions": [
      ["OS=='win'", {"sources": ["session-project-root.cc"], "msvs_settings": {"VCCLCompilerTool": {"AdditionalOptions": ["/std:c++17", "/W4", "/WX"]}}}],
      ["OS=='mac'", {"sources": ["session-project-root-posix.cc"], "xcode_settings": {"CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "11.0", "GCC_TREAT_WARNINGS_AS_ERRORS": "YES"}}]
    ]
  }]
}
