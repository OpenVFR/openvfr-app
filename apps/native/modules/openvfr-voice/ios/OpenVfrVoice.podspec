Pod::Spec.new do |s|
  s.name           = 'OpenVfrVoice'
  s.version        = '1.0.0'
  s.summary        = 'Spoken alerts: attention tones and the system speech engine'
  s.description    = 'Plays a generated attention tone and speaks a phrase with AVSpeechSynthesizer, ducking other audio.'
  s.license        = 'MIT'
  s.author         = 'OpenVFR'
  s.homepage       = 'https://github.com/OpenVFR/openvfr-app'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/OpenVFR/openvfr-app.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
