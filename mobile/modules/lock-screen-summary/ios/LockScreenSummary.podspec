require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'LockScreenSummary'
  s.version        = package['version']
  s.summary        = 'Lock Screen Live Activity'
  s.homepage       = 'https://fitlogr.com'
  s.license        = 'MIT'
  s.author         = 'fitlogr'
  s.platforms      = { :ios => '16.2' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'ActivityKit'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.{h,m,mm,swift}'
end
