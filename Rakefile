require 'rake/clean'

require 'fileutils'

include Rake::DSL if defined?(Rake::DSL)

desc 'Build the unpacked Chrome extension in build/extension'
task :build do
  require_relative 'app'

  output = File.join(__dir__, 'build', 'extension')
  FileUtils.rm_rf(output)
  FileUtils.mkdir_p(output)
  FileUtils.cp_r(File.join(__dir__, 'public', '.'), output)
  assets = File.join(output, 'assets')
  FileUtils.mkdir_p(assets)

  %w[application.js application.css].each do |name|
    asset = App.sprockets.find_asset(name)
    raise "Asset not found: #{name}" unless asset

    File.binwrite(File.join(assets, name), asset.to_s)
  end
end

task :cucumber do
  ruby '-S', 'cucumber'
end

task :default => ['cucumber']

