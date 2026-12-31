require 'json'
require 'minitest/autorun'
require 'open3'
require 'pathname'

class ExtensionBuildTest < Minitest::Test
  ROOT = Pathname.new(File.expand_path('..', __dir__))
  OUTPUT = ROOT.join('build', 'extension')

  def test_build_produces_a_loadable_extension_layout
    output, status = Open3.capture2e('bundle', 'exec', 'rake', 'build', chdir: ROOT.to_s)
    assert status.success?, output

    manifest = JSON.parse(OUTPUT.join('manifest.json').read)
    assert_equal 3, manifest.fetch('manifest_version')
    assert OUTPUT.join(manifest.fetch('background').fetch('service_worker')).file?

    popup = OUTPUT.join(manifest.fetch('action').fetch('default_popup'))
    assert popup.file?
    references = popup.read.scan(/(?:src|href)="([^"]+)"/).flatten
    assert_includes references, '../assets/application.js'
    assert_includes references, '../assets/application.css'
    references.each do |reference|
      resource = popup.dirname.join(reference).cleanpath
      assert resource.file?, "Missing popup resource: #{reference}"
      assert_operator resource.size, :>, 0
    end

    icons = manifest.fetch('icons').values + [manifest.fetch('action').fetch('default_icon')]
    icons.each { |icon| assert OUTPUT.join(icon).file?, "Missing icon: #{icon}" }
  end
end
