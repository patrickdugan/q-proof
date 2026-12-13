# Create a personal-team-compatible demo target from the native BlueWallet target.
# Run before pod install; source files/frameworks stay shared with upstream.
require 'xcodeproj'
project = Xcodeproj::Project.open(File.expand_path('../ios/BlueWallet.xcodeproj', __dir__))
source = project.targets.find { |target| target.name == 'BlueWallet' }
project.targets.find { |target| target.name == 'QProofDemo' }&.remove_from_project
standalone = project.new_target(:application, 'QProofDemo', :ios, '15.1')
source.build_configurations.each do |original|
  config = standalone.build_configurations.find { |item| item.name == original.name }
  config.build_settings = Marshal.load(Marshal.dump(original.build_settings))
  config.base_configuration_reference = original.base_configuration_reference
  config.build_settings.delete_if { |key, _| key.start_with?('PROVISIONING_PROFILE', 'DEVELOPMENT_TEAM', 'CODE_SIGN_IDENTITY') }
  config.build_settings['ASSETCATALOG_COMPILER_APPICON_NAME'] = 'QProofMainnetIcon'
  config.build_settings['PRODUCT_NAME'] = 'QProofDemo'
  config.build_settings['PRODUCT_MODULE_NAME'] = 'BlueWallet'
  config.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'io.qproof.bluewallet.mainnet'
  config.build_settings['CODE_SIGN_ENTITLEMENTS'] = 'QProofDemo.entitlements'
  config.build_settings['CODE_SIGN_STYLE'] = 'Automatic'
  config.build_settings['CODE_SIGN_IDENTITY'] = 'Apple Development'
end
[source.source_build_phase, source.resources_build_phase, source.frameworks_build_phase].each do |phase|
  destination = case phase.isa
                when 'PBXSourcesBuildPhase' then standalone.source_build_phase
                when 'PBXResourcesBuildPhase' then standalone.resources_build_phase
                else standalone.frameworks_build_phase
                end
  phase.files.each do |item|
    next unless item.file_ref
    next if item.file_ref.path&.include?('Pods_BlueWallet')
    added = destination.add_file_reference(item.file_ref, true)
    added.settings = Marshal.load(Marshal.dump(item.settings)) if item.settings
  end
end
# Keep the React Native release bundle; CocoaPods installs its own native phases.
source.shell_script_build_phases.each do |phase|
  next unless phase.name == 'Bundle React Native code and images'
  added = standalone.new_shell_script_build_phase(phase.name)
  added.shell_path = phase.shell_path
  added.shell_script = phase.shell_script
  added.input_paths = phase.input_paths
  added.output_paths = phase.output_paths
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(standalone)
scheme.set_launch_target(standalone)
scheme.save_as(project.path, 'QProofDemo')
puts 'Created QProofDemo: native wallet, no push/shared extensions; separate app identity.'
